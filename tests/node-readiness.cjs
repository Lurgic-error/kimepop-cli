const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const { execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");
const { hashContent, readState } = require("../utils/state");

const cli = (cwd, ...args) => execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
  cwd, stdio: "pipe", encoding: "utf8", timeout: 30000,
});
const read = (root, name) => fs.readFileSync(path.join(root, name), "utf8");
function fixture(t, driver = "sqlite") {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "kp-ready-"));
  const root = path.join(parent, "shop");
  const env = {
    NODE_ENV: "test", LOG_LEVEL: "silent", AUTH_MODE: "jwt", JWT_SECRET: randomBytes(48).toString("hex"),
    DATABASE_URL: path.join(parent, "test.db"),
  };
  for (const [name, value] of Object.entries(env)) {
    const prior = process.env[name];
    process.env[name] = value;
    t.after(() => { if (prior === undefined) delete process.env[name]; else process.env[name] = prior; });
  }
  cli(parent, "new", "shop", "--db", driver);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return root;
}

async function serve(t, root) {
  const { createApp } = require(path.join(root, "src/app"));
  const listener = createApp().listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => listener.close());
  const port = String(listener.address().port);
  // Each probe starts a fresh connection, as the container command does.
  // Synchronous migration can outlast a previous HTTP keep-alive socket.
  const get = (route) => fetch("http://127.0.0.1:" + port + route, {
    headers: { Connection: "close" }, signal: AbortSignal.timeout(4000),
  });
  async function check(available) {
    const response = await get("/ready");
    assert.equal(response.status, available ? 200 : 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { success: available });
  }
  async function container() {
    const command = read(root, "Dockerfile").match(/^\s*CMD node -e "(.+)"$/m)?.[1];
    assert.ok(command?.includes("/ready"));
    return promisify(execFile)(process.execPath, ["-e", command], {
      cwd: root, env: { PORT: port }, timeout: 5000,
    }).then(() => 0, (error) => error.code);
  }
  return { get, check, container };
}

test("generated SQLite readiness checks the live guard, preserves health and recovers after a lock", async (t) => {
  const root = fixture(t);
  cli(root, "m", "item", "-f", "name:string!");
  const { connectDatabase, disconnectDatabase } = require(path.join(root, "src/db"));
  const { get, check, container } = await serve(t, root);
  async function health(database) {
    const response = await get("/health");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok", name: "shop", env: "test", database });
  }
  await health("down");
  await check(false);
  execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
  await connectDatabase();
  const control = require("better-sqlite3")(process.env.DATABASE_URL);
  try {
    const version = () => control.pragma("data_version", { simple: true });
    const initial = version();
    await check(true);
    await health("connected");
    assert.equal(await container(), 0);
    assert.equal(version(), initial, "the readiness probe must not write");
    assert.equal((await get("/api/v1/items")).status, 401);
    const guard = control.prepare("UPDATE kp_documents SET payload=? WHERE collection='_control' AND record='write'");
    assert.equal(guard.run("invalid").changes, 1);
    await health("connected");
    await check(false);
    assert.equal(await container(), 1);
    guard.run("1");
    await check(true);
    control.exec("BEGIN EXCLUSIVE");
    const start = Date.now();
    try {
      await check(false);
      assert.ok(Date.now() - start < 2700, "locked storage exceeded the container budget");
    } finally {
      control.exec("ROLLBACK");
    }
    await check(true);
  } finally {
    control.close();
    await disconnectDatabase();
  }
  await health("down");
  await check(false);
  await connectDatabase();
  try { await check(true); } finally { await disconnectDatabase(); }
});

test("the pooled SQL readiness query checks a live in-memory SQLite guard", async (t) => {
  const root = fixture(t);
  const sql = require(path.join(root, "src/core/db/sql"));
  const { check } = await serve(t, root);
  await sql.connect({ driver: "sqlite", uri: ":memory:" }, true);
  try {
    await check(true);
    await sql.transaction((tx) => tx("kp_documents").where({ collection: "_control", record: "write" }).delete());
    assert.equal(sql.ready(), true);
    await check(false);
  } finally {
    await sql.disconnect();
  }
});

test("generated MongoDB readiness shares a bounded ping and hides errors", async (t) => {
  const root = fixture(t, "mongodb");
  const db = require(path.join(root, "src/db"));
  let calls = 0;
  let ping;
  // The Express listener is real. Simulate the driver to test a hung ping
  // and late recovery without connecting to any MongoDB server.
  const connection = {
    readyState: 0,
    db: {
      command(input, options) {
        calls++;
        assert.deepEqual(input, { ping: 1 });
        assert.ok(options.timeoutMS > 0 && options.timeoutMS < 2000);
        return ping();
      },
    },
  };
  db.mongoose = { connection };
  const { check } = await serve(t, root);
  await check(false);
  assert.equal(calls, 0);
  connection.readyState = 1;
  ping = async () => ({ ok: 1 });
  await check(true);
  ping = async () => { throw Error("private detail"); };
  await check(false);
  let release;
  ping = () => new Promise((resolve) => { release = resolve; });
  const start = Date.now();
  await Promise.all([check(false), check(false), check(false)]);
  assert.ok(Date.now() - start < 2700);
  assert.equal(calls, 3);
  await check(false);
  assert.equal(calls, 3, "keep at most one stalled operation");
  release({ ok: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  ping = async () => ({ ok: 0 });
  await check(false);
  ping = async () => {
    connection.db = { ...connection.db };
    return { ok: 1 };
  };
  await check(false);
  ping = async () => ({ ok: 1 });
  await check(true);
});

function beforeReadiness(t) {
  const root = fixture(t);
  const app = read(root, "src/app.js").replace(/^  app\.get\("\/ready".*\n/m, "");
  const probe = read(path.join(__dirname, "fixtures/project-3.2.0"), "Dockerfile");
  fs.writeFileSync(path.join(root, "src/app.js"), app);
  fs.writeFileSync(path.join(root, "Dockerfile"), probe.replace(/\r?\n/g, "\r\n"));
  return root;
}

test("upgrade installs the current readiness route and container probe only on a stock application", async (t) => {
  const root = beforeReadiness(t);
  const preview = cli(root, "upgrade", "--dry-run");
  assert.match(preview, /Dockerfile/);
  assert.doesNotMatch(read(root, "src/app.js"), /app\.get\("\/ready"/);
  assert.match(read(root, "Dockerfile"), /\/health/);
  cli(root, "upgrade", "--allow-dirty");
  const app = read(root, "src/app.js"), probe = read(root, "Dockerfile");
  assert.match(app, /app\.get\("\/ready"/);
  assert.match(probe, /\/ready/);
  assert.ok(!probe.replaceAll("\r\n", "").includes("\n"));
  for (const file of ["src/app.js", "Dockerfile"])
    assert.equal(readState(root).authored[file], hashContent(read(root, file)));
  const { check } = await serve(t, root);
  await check(false);
  assert.doesNotMatch(cli(root, "upgrade", "--dry-run"), /would update.*(?:src\/app\.js|Dockerfile)/);
  assert.equal(read(root, "src/app.js"), app);
});

test("authored apps and deployment checks stay under developer control", (t) => {
  const root = beforeReadiness(t);
  const original = read(root, "src/app.js");
  const app = original + "\n// User-owned middleware\n";
  const probe = read(root, "Dockerfile");
  fs.writeFileSync(path.join(root, "src/app.js"), app);
  cli(root, "upgrade", "--allow-dirty");
  assert.equal(read(root, "src/app.js"), app);
  assert.equal(read(root, "Dockerfile"), probe);
  fs.writeFileSync(path.join(root, "src/app.js"), original);
  const custom = probe + "\n# Operator's custom probe\n";
  fs.writeFileSync(path.join(root, "Dockerfile"), custom);
  const report = cli(root, "upgrade", "--allow-dirty");
  assert.match(report, /manual.*Dockerfile/i);
  assert.equal(read(root, "Dockerfile"), custom);
  assert.match(read(root, "src/app.js"), /app\.get\("\/ready"/);
});

test("a failed container probe update rolls back the readiness route", (t) => {
  const root = beforeReadiness(t);
  const app = read(root, "src/app.js");
  const probe = read(root, "Dockerfile");
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (temp, dest) => {
    if (dest === path.join(root, "Dockerfile")) throw Error("Read-only probe");
    rename(temp, dest);
  });
  const upgrade = require("../commands/upgradeExplorer");
  assert.throws(() => upgrade(root, "shop"), /Read-only probe/);
  assert.equal(read(root, "src/app.js"), app);
  assert.equal(read(root, "Dockerfile"), probe);
});
