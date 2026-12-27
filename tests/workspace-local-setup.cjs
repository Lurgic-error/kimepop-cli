const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, randomBytes } = require("node:crypto");
const linked = require("./workspace-links-fixture.cjs");

async function requestScope(app, selection) {
  const { revision, selectionScope } = await app.call("read");
  return { revision, selectionScope, environment: "development", selection };
}

const handoff = (scope, review, name, page = "environment") => ({
  ...scope,
  id: review.id,
  name,
  page,
});

test("local address hints parse each runtime's profile without reading data or resolving a remote host", (t) => {
  const { localSettings } = require("../gui/workspace-setup");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-local-profiles-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hint = (runtime, database, env) => localSettings(env, { runtime, database }, root);
  for (const runtime of ["go", "node"]) {
    for (const [database, uri] of [
      ["postgres", "postgresql://[::1]/sample"],
      [
        "mysql",
        runtime === "go" ? "local:@tcp(127.0.0.1:3306)/sample?parseTime=true" : "mysql://127.0.0.1/sample",
      ],
      ["mongodb", "mongodb://localhost/sample"],
    ]) {
      const key = database === "mongodb" && runtime === "node" ? "MONGO_URI" : "DATABASE_URL";
      const values = { [key]: uri, DB_DRIVER: database };
      assert.deepEqual(hint(runtime, database, values), { launch: "local", location: "loopback" });
      assert.equal(hint(runtime, database, { ...values, NODE_ENV: "production" }).launch, "blocked");
      assert.equal(hint(runtime, database, { ...values, APP_ENV: "staging" }).launch, "blocked");
      assert.equal(hint(runtime, database, { ...values, KIMEPOP_TENANT_MODE: "isolated" }).launch, "blocked");
      assert.equal(
        hint(runtime, database, { [key]: uri.replace(/localhost|127\.0\.0\.1|\[::1\]/, "db.invalid") })
          .location,
        "outside",
      );
      assert.equal(hint(runtime, database, { ...values, DB_DRIVER: "sqlite" }).location, "driver");
      assert.equal(hint(runtime, database, { [key]: "invalid" }).location, "invalid");
      assert.equal(hint(runtime, database, {}).location, "missing");
    }
  }
  const file = path.join(root, "sample.db");
  const sqlite = (value) => hint("node", "sqlite", { DATABASE_URL: value }).location;
  assert.equal(sqlite(file), "new");
  assert.ok(!fs.existsSync(file));
  fs.writeFileSync(file, "");
  assert.equal(sqlite(file), "file");
  fs.symlinkSync(file, path.join(root, "link.db"));
  assert.equal(sqlite("link.db"), "invalid");
  assert.equal(sqlite(path.join(root, "..", "other.db")), "outside");
});

test("local setup uses one exact selection, returns no values and never starts an operation", async (t) => {
  const app = await linked(t, "node");
  const scope = await requestScope(app, ["orders"]);
  const { revision } = scope;
  const before = await app.call("read");
  const source = await app.request("/project");
  const privateKey = randomBytes(48).toString("hex");
  process.env.JWT_SECRET = privateKey;
  process.env.DATABASE_URL = "internalPreview.db";
  const result = await app.call("setup", scope);
  assert.deepEqual(result.selection, ["orders"]);
  assert.equal(result.environment, "development");
  assert.equal(result.revision, revision);
  assert.equal(result.selectionScope, scope.selectionScope);
  assert.deepEqual(result.additions, ["invoicing"]);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(
    result.rows.map((r) => r.name),
    ["orders"],
  );
  assert.equal(result.rows[0].database, "sqlite");
  assert.equal(result.rows[0].location, "new");
  assert.equal(result.rows[0].profile, "project");
  assert.equal(result.rows[0].configuration, "inherited");
  assert.ok(["ready", "manual", "missing"].includes(result.rows[0].packages));
  const publicBody = JSON.stringify(result);
  assert.ok(!publicBody.includes(privateKey));
  assert.doesNotMatch(
    publicBody,
    /JWT|\.env|internalPreview|\.db|\/services\/|session|port|token|password|secret|path/i,
  );
  assert.equal(fs.existsSync(path.join(app.root, "services/orders/internalPreview.db")), false);
  assert.deepEqual(await app.call("read"), before);
  assert.deepEqual(await app.request("/project"), source);
  const child = await app.request("/service", { name: "orders", revision });
  for (const session of ["", child.session])
    await app.request("/service", { action: "operations", verb: "setup", ...scope }, 403, session);
  for (const invalid of [
    { environment: "production" },
    { environment: "testing" },
    { environment: "staging" },
    { revision: "wrong" },
    { selectionScope: "wrong" },
    { selectionScope: undefined },
    { selection: [] },
    { selection: ["orders", "orders"] },
    { selection: ["missing"] },
    { confirmed: true },
    { name: "orders" },
    { uri: "ignored" },
  ])
    await app.call("setup", { ...scope, ...invalid }, 422);

  const review = await app.call("setup", scope);
  const action = handoff(scope, review, "orders");
  for (const invalid of [
    { id: "bad" },
    { id: randomUUID() },
    { name: "invoicing" },
    { name: ["orders"] },
    { page: "releases" },
    { page: "run" },
    { selection: ["invoicing", "orders"] },
    { environment: "staging" },
    { confirmed: true },
  ])
    await app.call("openSetup", { ...action, ...invalid }, 422);
  const valid = await app.call("openSetup", action);
  assert.equal(valid.session, child.session);
  assert.equal(valid.name, "orders");
  assert.equal(valid.page, "environment");
  assert.equal(valid.id, review.id);
  assert.equal((await app.call("read")).recent.length, 0);
});

test("a stale local setup cannot hand off after an override, owner replacement or target change", async (t) => {
  const app = await linked(t, "node");
  const scope = await requestScope(app, ["orders", "invoicing"]);
  const review = () => app.call("setup", scope);
  const previous = await review();
  const { session } = await app.request("/service", { revision: scope.revision, name: "orders" });
  const old = await app.request("/settings", { action: "read" }, 200, session);
  const updated = await app.request(
    "/settings",
    {
      action: "update",
      confirmed: true,
      revision: old.revision,
      values: { API_PREFIX: "/private-preview" },
    },
    200,
    session,
  );
  assert.ok(updated.overrides.includes("API_PREFIX"));
  const stale = await app.call("openSetup", handoff(scope, previous, "invoicing"), 422);
  assert.match(stale, /changed|again/);
  const fresh = await review();
  assert.equal(fresh.rows[0].configuration, "overrides");
  assert.equal(fresh.rows[1].configuration, "inherited");
  assert.ok(!JSON.stringify(fresh).includes("private-preview"));
  assert.deepEqual(fresh.additions, []);
  process.env.APP_ENV = "production";
  await app.call("openSetup", handoff(scope, fresh, "orders"), 422);
  const blocked = await review();
  assert.ok(blocked.rows.every((r) => r.launch === "blocked"));
  await app.call("plan", { ...scope, task: "start" }, 422);
  process.env.APP_ENV = "development";
  const active = await review();
  const service = path.join(app.root, "services", "orders");
  const previousFolder = path.join(app.root, "earlier");
  fs.renameSync(service, previousFolder);
  fs.cpSync(previousFolder, service, { recursive: true });
  const current = await app.call("read");
  assert.equal(current.revision, scope.revision);
  assert.notEqual(current.selectionScope, scope.selectionScope);
  await app.call("openSetup", handoff(scope, active, "orders"), 422);
  await app.call("setup", scope, 422);
  assert.equal(current.recent.length, 0);
});

test("saved profiles and SQLite file replacements invalidate the entire review without exposing the target", async (t) => {
  const app = await linked(t, "node");
  const { DatabaseSync } = require("node:sqlite");
  const scope = await requestScope(app, ["orders", "invoicing"]);
  const filename = "scope-probe.db";
  const file = path.join(app.root, "services/orders", filename);
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE data (id INTEGER)");
  db.close();
  const original = await app.call("setup", scope);
  const { session } = await app.request("/service", { revision: scope.revision, name: "orders" });
  const prior = await app.request("/database", { action: "read" }, 200, session);
  const changed = await app.request(
    "/database",
    {
      action: "connect",
      confirmed: true,
      revision: prior.revision,
      changeId: randomUUID(),
      name: "Hidden fixture",
      uri: filename,
    },
    200,
    session,
  );
  assert.ok(changed.active);
  await app.call("openSetup", handoff(scope, original, "invoicing"), 422);
  const current = await app.call("setup", scope);
  assert.equal(current.rows[0].profile, "saved");
  assert.equal(current.rows[0].location, "file");
  assert.equal(current.rows[1].profile, "project");
  assert.ok(!JSON.stringify(current).includes(changed.active));
  assert.doesNotMatch(JSON.stringify(current), /Hidden fixture|scope-probe|\.db|inode|birthtime/i);
  const target = handoff(scope, current, "orders", "connections");
  assert.equal((await app.call("openSetup", target)).session, session);
  // Same service folder, path, profile, source revision and bytes. The local
  // database itself was replaced while this review remained open.
  const priorFile = path.join(path.dirname(app.root), "old.db");
  fs.renameSync(file, priorFile);
  fs.copyFileSync(priorFile, file);
  assert.equal((await app.call("read")).revision, scope.revision);
  await app.call("openSetup", target, 422);
  const after = await app.call("setup", scope);
  assert.deepEqual(after.rows, current.rows);
  const grant = await app.call("openSetup", handoff(scope, after, "orders", "connections"));
  assert.equal(grant.session, session);
});

test(
  "mixed setup distinguishes a matching Go build from an earlier owner's receipt",
  {
    skip: !process.env.KIMEPOP_GO || process.env.KP_OPERATIONS_LIVE !== "1",
    timeout: 230000,
  },
  async (t) => {
    const app = await linked(t, "go");
    const scope = await requestScope(app, ["orders", "invoicing"]);
    const initial = await app.call("setup", scope);
    assert.equal(initial.rows[1].runtime, "go");
    assert.equal(initial.rows[1].build, undefined);
    assert.equal((await app.run("build", "development", ["invoicing"])).state, "Passed");
    await app.call("openSetup", handoff(scope, initial, "invoicing", "connections"), 422);
    const built = await app.call("setup", scope);
    assert.equal(built.rows[1].build.state, "Passed");
    assert.ok(Number.isSafeInteger(built.rows[1].build.at));
    const target = await app.call("openSetup", handoff(scope, built, "invoicing", "connections"));
    const saved = await app.request("/project", {}, 200, target.session);
    assert.equal(saved.design.name, "invoicing");
    assert.equal(saved.design.runtime, "go");
    const service = path.join(app.root, "services", "invoicing");
    const earlier = path.join(app.root, "old-invoicing");
    fs.renameSync(service, earlier);
    fs.cpSync(earlier, service, { recursive: true });
    // A fresh operator can inspect this new folder. Keep older build evidence private.
    const fresh = (await app.request("/choose")).session;
    const call = (verb, data) => app.request("/service", { action: "operations", verb, ...data }, 200, fresh);
    const { selectionScope } = await call("read");
    assert.notEqual(selectionScope, scope.selectionScope);
    assert.equal((await call("setup", { ...scope, selectionScope })).rows[1].build, undefined);
  },
);
