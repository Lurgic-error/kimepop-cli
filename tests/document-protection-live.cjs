// Opt in with KP_OPERATIONS_LIVE=1, KP_PRIVATE_RELATIONS_DB=mysql or mongodb
// and KIMEPOP_GUI_TEST_GO. Each invocation owns a new loopback database.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { testEnvironment } = require("../scripts/verify-gui.cjs");
const privateDatabase = require("./fixtures/workflow-database.cjs");

const engine = process.env.KP_PRIVATE_RELATIONS_DB;

// Inspect the raw store, including projections, old values and audit entries.
// Only the fixture can supply a connection. Never print a payload or DSN.
async function inspectStore(db, { namesOnly = false } = {}) {
  const uri = db.uri();
  try {
    if (db.driver === "mongodb") {
      const { MongoClient } = require("mongoose").mongo;
      const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
      try {
        await client.connect();
        const database = client.db("kp_workflow");
        if (namesOnly) {
          const names = await database.listCollections({}, { nameOnly: true }).toArray();
          return names.map(({ name }) => name).sort();
        }
        return await database.collection("kp_documents").find({}).toArray();
      } finally {
        await client.close();
      }
    }
    const [, user, password, port] =
      /^(\w+):([a-f0-9]+)@tcp\(127\.0\.0\.1:(\d+)\)\/kp_workflow\?parseTime=true$/.exec(uri);
    const client = await require("mysql2/promise").createConnection({
      user,
      password,
      host: "127.0.0.1",
      port: Number(port),
      database: "kp_workflow",
      serverPublicKey: fs.readFileSync(db.settings.MYSQL_SERVER_PUBLIC_KEY_FILE, "utf8"),
    });
    try {
      if (namesOnly) {
        const [tables] = await client.query("SHOW TABLES");
        return tables.map((row) => Object.values(row)[0]).sort();
      }
      return (await client.query("SELECT * FROM kp_documents"))[0];
    } finally {
      await client.end();
    }
  } catch {
    throw Error("Could not inspect the private document database.");
  }
}

function parse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    throw Error("Expected a JSON document.");
  }
}

async function stored(db, id, version, values) {
  const docs = await inspectStore(db);
  const raw = JSON.stringify(docs);
  assert.ok(!values.some((v) => raw.includes(v)), "Plaintext in the record, projection or audit");
  const rows = docs
    .map((d) => (db.driver === "mysql" ? parse(d.payload).Payload : d.data?.payload))
    .filter(Boolean)
    .map(parse);
  const records = rows.filter((r) => r.profileId === id);
  assert.equal(records.length, 1);
  const record = records[0];
  assert.equal(record.version, version);
  const note = record.privateNote;
  assert.ok(typeof note === "string" && /^kp-v[12]\..+/.test(note), "Expected a protected field envelope");
  const events = rows.filter((r) => r.id === id && r.eventName);
  assert.deepEqual(events.map((entry) => entry.eventName).sort(), [
    "PROFILE_CREATED",
    ...Array(version - 1).fill("PROFILE_UPDATED"),
  ]);
  assert.ok(!/kp-v[12]\./.test(JSON.stringify(events)), "Protected field envelope in audit");
  return note;
}

// Reuse one generated binary across restarts. Bind only to loopback and
// stop this child even if an HTTP or database assertion fails.
async function serve(api, cwd, env, visit) {
  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const child = spawn(api, [], { cwd, env: { ...env, PORT: String(port) }, stdio: "ignore" });
  const closed = once(child, "close");
  await once(child, "spawn");
  try {
    for (let attempt = 0; ; attempt++) {
      if (attempt === 200 || child.exitCode !== null || child.signalCode)
        throw Error("Protected service did not reach a healthy state.");
      const reply = await fetch(origin + "/health", {
        redirect: "error",
        signal: AbortSignal.timeout(1500),
      }).catch(() => null);
      if (reply?.ok && (await reply.json()).success === true) break;
      await delay(100);
    }
    await visit(origin + "/api/v1/profiles");
  } finally {
    const kill = setTimeout(() => child.kill("SIGKILL"), 12000);
    child.kill("SIGTERM");
    await closed;
    clearTimeout(kill);
  }
}

if (process.env.KP_OPERATIONS_LIVE === "1" && ["mysql", "mongodb"].includes(engine)) {
  test(
    "Go " + engine + " protects document fields across writes, audits and restart",
    { timeout: 300000 },
    async (t) => {
      const cli = process.env.KIMEPOP_GUI_TEST_GO;
      assert.ok(cli && path.isAbsolute(cli), "Set KIMEPOP_GUI_TEST_GO to the local Go CLI.");
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "kp-protected-docs-"));
      t.after(() => fs.rmSync(work, { recursive: true, force: true }));
      const root = path.join(work, "registry");
      const api = path.join(work, process.platform === "win32" ? "api.exe" : "api");
      const tools = { ...testEnvironment(process.env, work), GOWORK: "off", GOPROXY: "off" };
      const run = (cwd, program, args, env = tools) => {
        const result = spawnSync(program, args, { cwd, env, stdio: "ignore", timeout: 150000 });
        assert.equal(result.status, 0, engine + " " + args[0] + " failed");
      };
      run(work, cli, ["new", "registry", "--db", engine]);
      run(root, cli, ["add-module", "profile", "--fields", "title:string!,privateNote:encrypted!"]);
      run(root, cli, ["migrate", "create", "baseline"]);
      run(root, cli, ["doctor"]);
      run(root, "go", ["build", "-p", "1", "-o", api, "."]);

      const db = await privateDatabase(t, engine, "go");
      const env = {
        ...tools,
        ...db.settings,
        DATABASE_URL: db.uri(),
        DB_DRIVER: engine,
        AUTH_MODE: "jwt",
        JWT_SECRET: randomBytes(48).toString("hex"),
        APP_ENV: "test",
        HOST: "127.0.0.1",
        PORT: "0",
      };
      const keyed = { ...env, KIMEPOP_FIELD_KEY: randomBytes(32).toString("base64") };
      // A failed migration could still have installed the table or collection.
      // Inspect the same fresh database after each attempt, before any success.
      const names = () => inspectStore(db, { namesOnly: true });
      const before = await names();
      assert.deepEqual(before, [], "The private schema must start empty");
      run(root, cli, ["migrate", "apply", "--dry-run"], env);
      assert.deepEqual(await names(), before, "Preview changed the schema");
      for (const [label, keys, expected] of [
        ["missing key", {}, /KIMEPOP_FIELD_KEY/],
        ["short key", { KIMEPOP_FIELD_KEY: randomBytes(31).toString("base64") }, /KIMEPOP_FIELD_KEY/],
        [
          "unknown active key",
          { KIMEPOP_FIELD_KEYS: JSON.stringify({ Active: "absent", Keys: {} }) },
          /invalid field key configuration/i,
        ],
      ]) {
        const rejected = spawnSync(cli, ["migrate", "apply"], {
          cwd: root,
          env: { ...env, ...keys },
          encoding: "utf8",
          stdio: "pipe",
          timeout: 35000,
        });
        assert.deepEqual(await names(), before, label + " changed the schema");
        assert.ok(
          rejected.status === 1 && expected.test(rejected.stderr),
          label + " was not rejected by key validation",
        );
      }
      run(root, cli, ["migrate", "apply"], keyed);
      assert.deepEqual(await names(), ["kp_documents"], "A valid key must allow schema installation");
      run(root, cli, ["migrate", "verify"], keyed);
      t.diagnostic(
        "Preview and three rejected key configurations left the private schema empty. Valid key applied and verified.",
      );
      const missing = spawnSync(api, [], {
        cwd: root,
        env,
        stdio: "pipe",
        timeout: 35000,
        killSignal: "SIGKILL",
      });
      assert.ok(
        missing.status === 1 &&
          /database initialization failed|field key|KIMEPOP_FIELD_KEY/i.test(missing.stderr.toString()),
        "An initialized service must reject startup without its field key",
      );

      const values = [randomBytes(21).toString("hex"), randomBytes(37).toString("hex")];
      const request = async (url, method, expected, permission, body) => {
        const headers = { "content-type": "application/json" };
        if (permission) {
          const token = require("jsonwebtoken").sign(
            { userId: "fixture", permissions: ["profile:" + permission] },
            env.JWT_SECRET,
            { expiresIn: "1m" },
          );
          headers.authorization = "Bearer " + token;
        }
        const res = await fetch(url, {
          method,
          headers,
          redirect: "error",
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(15000),
        });
        const text = await res.text();
        assert.equal(res.status, expected, method + " returned " + res.status);
        assert.ok(
          !values.some((value) => text.includes(value)) && !/"privateNote"\s*:|kp-v[12]\./.test(text),
          "HTTP response exposed a protected field",
        );
        return parse(text).data;
      };
      let id, changed, rotated;
      await serve(api, root, keyed, async (base) => {
        await request(base, "GET", 401);
        const row = await request(base, "POST", 201, "create", { title: "Original", privateNote: values[0] });
        id = row.profileId;
        assert.ok(typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id));
        const record = base + "/" + id;
        const first = await stored(db, id, 1, values);
        assert.ok(first.startsWith("kp-v1."), "Expected the single-key envelope");
        await request(record, "PATCH", 403, "read", { version: 1, privateNote: values[1] });
        assert.ok(first === (await stored(db, id, 1, values)), "Denied patch changed the document");
        assert.equal((await request(record, "GET", 200, "read")).title, "Original");
        await request(record, "PATCH", 200, "update", {
          version: 1,
          title: "Revised",
          privateNote: values[1],
        });
        changed = await stored(db, id, 2, values);
        assert.ok(
          changed.startsWith("kp-v1.") && first.length < changed.length,
          "Updating the protected value did not replace its envelope",
        );
      });

      // Retain the original key until the new keyring has protected every
      // row. A public-only edit must carry the old value through the change.
      const ring = JSON.stringify({
        Active: "current",
        Keys: { current: randomBytes(32).toString("base64") },
      });
      await serve(api, root, { ...keyed, KIMEPOP_FIELD_KEYS: ring }, async (base) => {
        const record = base + "/" + id;
        const item = await request(record, "GET", 200, "read");
        assert.equal(item.title, "Revised");
        assert.equal(item.version, 2);
        assert.ok(JSON.stringify(await request(base, "GET", 200, "read")).includes(id));
        assert.ok(changed === (await stored(db, id, 2, values)), "Restart or read changed the stored field");
        await request(record, "PATCH", 200, "update", { version: 2, title: "Retained" });
        rotated = await stored(db, id, 3, values);
        assert.ok(rotated.startsWith("kp-v2.current."), "The new write should use the active wrapping key");
        assert.equal(
          rotated.split(".").at(-1).length,
          changed.split(".").at(-1).length,
          "Public-only patch lost the protected value",
        );
      });
      await serve(api, root, { ...env, KIMEPOP_FIELD_KEYS: ring }, async (base) => {
        const record = base + "/" + id;
        assert.equal((await request(record, "GET", 200, "read")).title, "Retained");
        assert.ok(rotated === (await stored(db, id, 3, values)), "Keyring-only restart changed the document");
      });
      t.diagnostic(
        "Missing key rejected, 401/403 enforced, three audited revisions and v1 to v2 restart inspected.",
      );
    },
  );
}
