// Run with the generated SQLite application's dependencies on NODE_PATH.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { execFileSync, spawn } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { hashContent, readState } = require("../utils/state");

const context = "src/middleware/requestContext.js";
const original = fs.readFileSync(path.join(__dirname, "fixtures/project-3.2.0", context), "utf8");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const marker = "synthetic-private-" + randomUUID();

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kp-request-id-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "catalog");
  const file = path.join(root, context);
  const env = {
    PATH: process.env.PATH, NODE_PATH: process.env.NODE_PATH,
    DATABASE_URL: path.join(base, "catalog.db"), DB_DRIVER: "sqlite",
    AUTH_MODE: "jwt", JWT_SECRET: randomBytes(48).toString("hex"), NODE_ENV: "production",
    KIMEPOP_CONSOLE_AUDIT: "1", KIMEPOP_CONSOLE_REQUEST_ID: "1", KIMEPOP_CONSOLE_NOSTORE: "1",
  };
  const run = (args, cwd = root) => execFileSync(process.execPath, args, {
    cwd, env, encoding: "utf8", stdio: "pipe", timeout: 30000,
  });
  const cli = (...args) => run([require.resolve("../bin/cli.js"), ...args], args[0] === "new" ? base : root);
  cli("new", "catalog", "--db", "sqlite");
  cli("m", "item", "--fields", "name:string!");
  const issued = new Set();
  const token = require("jsonwebtoken").sign({
    userId: "fixture-editor", permissions: ["item:read", "item:create", "item:update", "console:audit"],
  }, env.JWT_SECRET, { expiresIn: "5m" });
  const probe = path.join(root, "probe.cjs");
  // Observe the real domain event without retaining its actor or data.
  fs.writeFileSync(probe, `
    const { eventsHandler } = require("./src/core/events");
    const { ItemEvents } = require("./src/modules/item/events");
    for (const name of [ItemEvents.CREATED, ItemEvents.UPDATED]) {
      eventsHandler.subscribe(name, (event) => {
        require("node:fs").appendFileSync("observed", JSON.stringify({
          name, id: event.entity?.itemId, correlationId: event.correlationId,
        }) + "\\n");
      });
    }
  `);
  const events = () => fs.readFileSync(path.join(root, "observed"), "utf8").trim().split("\n").map(JSON.parse);
  async function service(work) {
    const child = spawn(process.execPath, ["--require", probe, require.resolve("../gui/operation-node.js")], {
      cwd: root, env, stdio: ["ignore", "pipe", "pipe", "pipe"],
    });
    const exit = once(child, "exit");
    const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
    let logs = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { logs += chunk; });
    const lines = require("node:readline").createInterface({ input: child.stdio[3] });
    try {
      const [line] = await Promise.race([once(lines, "line"), exit.then(() => [null])]);
      assert.ok(line, "generated server must start");
      const { port } = JSON.parse(line);
      assert.ok(Number.isInteger(port) && port > 0);
      const origin = "http://127.0.0.1:" + port + "/api/v1/items";
      await work(async (method, suffix, data, input, auth = true) => {
        const response = await fetch(origin + suffix, {
          method, signal: AbortSignal.timeout(5000), body: data && JSON.stringify(data),
          headers: {
            "content-type": "application/json",
            ...(auth && { authorization: "Bearer " + token }),
            ...(input && { "x-correlation-id": input }),
          },
        });
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.ok(uuid.test(response.headers.get("x-request-id")), "preserve the separate console ID");
        const id = response.headers.get("x-correlation-id");
        assert.ok(uuid.test(id) && id !== input, "mint a server-owned correlation ID");
        assert.ok(!issued.has(id), "each request needs a distinct ID");
        issued.add(id);
        return { id, status: response.status, body: await response.json() };
      });
    } finally {
      child.kill();
      await exit;
      clearTimeout(timer);
      assert.ok(!logs.includes(marker) && !logs.includes(token), "keep private data and credentials out of logs");
    }
  }
  function database() {
    run(["src/db.js", "migrate"]);
    const db = new (require("better-sqlite3"))(env.DATABASE_URL);
    t.after(() => db.close());
    return db;
  }
  return { root, file, cli, run, service, events, database, read: () => fs.readFileSync(file, "utf8") };
}
const rows = (db) => db.prepare("SELECT payload FROM kp_documents WHERE collection='auditLog'").all()
  .map(({ payload }) => JSON.parse(payload));

test("generated writes correlate the committed audit and event without crossing concurrent or failed requests", async (t) => {
  const app = fixture(t);
  const db = app.database();
  await app.service(async (call) => {
    const created = await call("POST", "", { name: marker });
    assert.equal(created.status, 201);
    const id = created.body.data.itemId;
    assert.equal(rows(db).length, 1);
    assert.equal(rows(db)[0].correlationId, created.id);
    assert.equal(app.events()[0].correlationId, created.id);
    const write = () => call("PATCH", "/" + id, { name: marker + "2", version: 1 }, randomUUID());
    const [ok, stale] = (await Promise.all([write(), write()])).sort((a, b) => a.status - b.status);
    assert.deepEqual([ok.status, stale.status], [200, 409]);
    const audit = await call("GET", "/" + id + "/audit");
    assert.equal(audit.status, 200);
    for (const records of [audit.body.data, rows(db), app.events()]) {
      assert.deepEqual(records.map((row) => row.correlationId).sort(), [created.id, ok.id].sort());
      assert.ok(!JSON.stringify(records).includes(marker));
    }
    db.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON kp_documents WHEN NEW.collection='auditLog' " +
      "BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
    const rejected = await call("POST", "", { name: marker + "3" });
    assert.equal(rejected.status, 500);
    assert.equal(rows(db).length, 2);
    assert.equal(app.events().length, 2);
    assert.equal((await call("GET", "")).body.data.length, 1, "a failed journal rolls back the record");
  });
});

test("caller-controlled IDs never become response IDs, event metadata, or audit/log content", async (t) => {
  const app = fixture(t);
  const db = app.database();
  await app.service(async (call) => {
    const untrusted = "Bearer " + marker + "x".repeat(512);
    assert.equal((await call("POST", "", {}, untrusted, false)).status, 401);
    assert.equal((await call("POST", "", {}, untrusted)).status, 400);
    const posted = await call("POST", "", { name: marker }, untrusted);
    assert.equal(posted.status, 201);
    assert.deepEqual(rows(db).map((row) => row.correlationId), [posted.id]);
    assert.deepEqual(app.events().map((event) => event.correlationId), [posted.id]);
    assert.ok(!JSON.stringify(rows(db)).includes(marker));
  });
});

test("upgrade retains old journal bytes, correlates subsequent HTTP writes and leaves system writes unbound", async (t) => {
  const app = fixture(t);
  const db = app.database();
  const previous = original.replace(/\r?\n/g, "\r\n");
  fs.writeFileSync(app.file, previous);
  const old = { auditId: randomUUID(), action: "ITEM_CREATED", entityType: "Item", entityId: randomUUID(),
    occurredAt: new Date().toISOString() };
  db.prepare("INSERT INTO kp_documents VALUES ('auditLog', ?, ?)").run(old.auditId, JSON.stringify(old));
  assert.match(app.cli("upgrade", "--dry-run"), /would update.*src\/middleware\/requestContext\.js/);
  assert.equal(app.read(), previous);
  assert.match(app.cli("upgrade", "--allow-dirty"), /updated.*src\/middleware\/requestContext\.js/);
  const refreshed = app.read();
  assert.ok(!refreshed.replaceAll("\r\n", "").includes("\n"));
  assert.equal(readState(app.root).authored[context], hashContent(refreshed));
  assert.doesNotMatch(app.cli("upgrade", "--dry-run"), /src\/middleware\/requestContext\.js/);
  app.run(["-e", `(async () => {
    const db = require("./src/db");
    await db.connectDatabase();
    await require("./src/modules/item/repositories").itemRepository.create({ itemId:"system", name:"fixture" });
    await db.disconnectDatabase();
  })().catch(() => process.exit(1))`]);
  assert.equal(rows(db).find((row) => row.entityId === "system").correlationId ?? null, null);
  assert.equal(db.prepare("SELECT payload FROM kp_documents WHERE record=?").get(old.auditId).payload, JSON.stringify(old));
  let item;
  await app.service(async (call) => {
    item = await call("POST", "", { name: marker }, randomUUID());
    assert.equal(item.status, 201);
  });
  await app.service(async (call) => {
    const audit = await call("GET", "/" + item.body.data.itemId + "/audit");
    assert.equal(audit.status, 200);
    assert.deepEqual(audit.body.data.map((row) => row.correlationId), [item.id]);
  });
});

test("custom context survives upgrade and regeneration without elevating its header to a trusted receipt", async (t) => {
  const app = fixture(t);
  const db = app.database();
  const edited = original + "\n// Local middleware\n";
  fs.writeFileSync(app.file, edited);
  for (const flag of ["--dry-run", "--allow-dirty"]) {
    assert.match(app.cli("upgrade", flag), /manual.*src\/middleware\/requestContext\.js/);
    assert.equal(app.read(), edited);
  }
  app.cli("generate");
  assert.equal(app.read(), edited);
  await app.service(async (call) => {
    const created = await call("POST", "", { name: marker }, randomUUID());
    assert.equal(created.status, 201);
    assert.equal(rows(db)[0].correlationId, created.id);
  });
});
