const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const path = require("node:path");
const fs = require("node:fs");
const upgrade = require("../../commands/upgradeIam");
const { generateUseCase } = require("../../generators/useCases");
const fixture = require("./account-fixture.cjs");

function driver(env) {
  if (env.KIMEPOP_TEST_MONGO_URI) throw Error("Use private session fixtures only.");
  if (env.KP_TEST_SESSION_ARCHIVE_MONGO === "1") return "";
  const name = env.KP_ACCOUNT_SQL || "sqlite";
  if (name === "sqlite") return name;
  // Only accept the fresh databases made by scripts/gui-live/sql-iam.cjs.
  // Keep account-fixture's independent isolation checks in effect as well.
  const stop = () => { throw Error("Use the disposable SQL IAM runner."); };
  if (!["postgres", "mysql"].includes(name) || env.KP_LIVE_FIXTURE !== "1" ||
      env.KP_TENANT_FIXTURE !== "1" || !fs.existsSync("setup.json")) stop();
  const setup = JSON.parse(fs.readFileSync("setup.json", "utf8"));
  const postgres = name === "postgres";
  const port = postgres ? setup.pgPort : setup.myPort;
  const base = name + "://kp:" + (postgres ? setup.pg : setup.my) + "@127.0.0.1:" + port;
  const db = env.KP_ACCOUNT_MIGRATE?.match(/\/kp[0-9a-f]{20}(?:\?sslmode=disable)?$/)?.[0];
  if (!/^kpguide[0-9a-f]{8}$/.test(setup.tag) || !db || env.KP_ACCOUNT_MIGRATE !== base + db) stop();
  const service = env.KP_ACCOUNT_URL?.replace(/:\/\/kp[0-9a-f]{20}:[0-9a-f]{72}@/, "://");
  if (service !== name + "://127.0.0.1:" + port + db || service === env.KP_ACCOUNT_URL) stop();
  return name;
}

async function generate(t) {
  const original = process.env;
  process.env = { ...original, KP_ACCOUNT_SQL: driver(original) };
  let db, server, mongoose, existing;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (db) await db.disconnectDatabase();
    // Generated projects load separate model definitions but share this
    // worker's installed mongoose package. Release only this fixture's names.
    for (const name of mongoose?.modelNames() || [])
      if (!existing.has(name)) mongoose.deleteModel(name);
    process.env = original;
  });
  const generated = await fixture(t);
  return {
    ...generated,
    async listen() {
      await generated.seed();
      mongoose = generated.local("mongoose");
      existing = new Set(mongoose.modelNames());
      db = generated.local("./src/db");
      await db.connectDatabase();
      server = generated.local("./src/app").createApp().listen(0, "127.0.0.1");
      await once(server, "listening");
      return "http://127.0.0.1:" + server.address().port + "/api/v1/";
    },
  };
}

async function exercise({ listen, email, password }) {
  const origin = await listen();
  const request = async (method, path, auth, body, status = 200) => {
    const result = await fetch(origin + path, {
      method,
      headers: { "Content-Type": "application/json", ...(auth && { Authorization: "Bearer " + auth.accessToken }) },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    const content = await result.text();
    assert.equal(result.status, status, method + " " + path.split("/").pop() + " status " + result.status +
      (/refreshTokenHash/i.test(content) ? " (session projection)" : ""));
    if (path.startsWith("sessions")) assert.ok(!/refreshToken/i.test(content), "Unexpected private session field");
    return content && JSON.parse(content).data;
  };
  const signIn = () => request("POST", "auth/login", null, { email, password });
  const operator = await signIn();
  const list = (archived = false) => request("GET", "sessions" + (archived ? "?includeArchived=true" : ""), operator);
  const [self] = await list();
  await signIn();
  const target = (await list()).find(row => row.sessionId !== self.sessionId);
  assert.ok(target?.sessionId && target.version);
  const archive = "sessions/" + target.sessionId + "/archive";
  const reason = "Operator reviewed session retirement";
  const body = { version: target.version, reason };
  await request("PATCH", archive, null, body, 401);
  await request("PATCH", archive, operator, { ...body, reason: "" }, 400);
  await request("PATCH", archive, operator, { ...body, version: target.version + 1 }, 409);
  assert.equal((await list()).length, 2);
  await request("PATCH", archive, operator, body);
  const visible = await list();
  assert.equal(visible.length, 1);
  assert.ok(visible[0].sessionId === self.sessionId);
  const records = await list(true);
  const closed = records.filter(row => row.isArchived);
  assert.equal(closed.length, 1);
  assert.ok(closed[0].sessionId === target.sessionId);
  assert.equal(closed[0].version, target.version + 1);
  assert.equal(closed[0].archiveReason, reason);
  assert.equal(closed[0].revokedReason, "administrator");
  assert.equal(closed[0].revokedAt, closed[0].archivedAt);
}

test("generated IAM archives only the reviewed session and preserves sensitive field projection", {
  timeout: 120000,
}, async t => {
  await exercise(await generate(t));
});

test("IAM upgrade repairs the exact stock archive action and protects authored code", {
  timeout: 120000,
}, async t => {
  const generated = await generate(t);
  const { root, cli } = generated;
  const name = "src/modules/sessions/use-cases/archiveSession.js";
  const file = path.join(root, name);
  const current = fs.readFileSync(file, "utf8");
  const stock = generateUseCase({
    naming: {
      singular: "Session", plural: "Sessions", camelSingular: "session",
      camelPlural: "sessions", idField: "sessionId",
    },
  }, "archive").source;
  const authored = stock + "// Local archive policy\n";
  fs.writeFileSync(file, authored);
  assert.throws(() => upgrade.plan(root), /Review your authored .*archiveSession/);
  assert.equal(fs.readFileSync(file, "utf8"), authored);
  fs.writeFileSync(file, stock);
  assert.equal(upgrade.supportsPolicy(root), true, "The previous issuer still supports account policy");
  assert.equal(upgrade.ready(root), false);
  assert.deepEqual(upgrade.plan(root).map(change => change.name), [name]);
  cli(root, "upgrade-iam", "--dry-run");
  assert.equal(fs.readFileSync(file, "utf8"), stock);
  cli(root, "upgrade-iam");
  assert.equal(fs.readFileSync(file, "utf8"), current);
  cli(root, "generate");
  assert.equal(fs.readFileSync(file, "utf8"), current);
  assert.deepEqual(upgrade.plan(root), []);
  await exercise(generated);
});
