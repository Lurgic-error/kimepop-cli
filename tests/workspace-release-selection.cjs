const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const linked = require("./workspace-links-fixture.cjs");

async function scopeFor(app, environment, selection = ["orders"]) {
  const { revision, selectionScope, profiles } = await app.call("read");
  return { revision, selectionScope, selection, environment, version: profiles[environment].version };
}

function entry(scope, review, name = "orders") {
  return { ...scope, id: review.id, name, page: "releases" };
}

test("target selection is local and private, and opens only the reviewed service and profile", async (t) => {
  const app = await linked(t, "node");
  const privateValue = randomBytes(48).toString("hex");
  process.env.JWT_SECRET = privateValue;
  process.env.DATABASE_URL = "private-target.db";
  const before = await app.call("read");
  const scope = await scopeFor(app, "staging");
  const review = await app.call("releaseSelection", scope);
  assert.equal(review.environment, "staging");
  assert.equal(review.profile, "unsaved");
  assert.deepEqual(review.selection, ["orders"]);
  assert.deepEqual(review.outside, ["invoicing"]);
  assert.deepEqual(review.rows, [{ name: "orders", runtime: "node", checks: [] }]);
  assert.deepEqual(await app.call("read"), before);
  const check = JSON.stringify(review);
  assert.ok(!check.includes(privateValue));
  assert.doesNotMatch(
    check,
    /JWT|\.env|private-target|\.db|session|port|token|password|secret|path|runner|artifact/i,
  );
  assert.equal(fs.existsSync(path.join(app.root, "services/orders/private-target.db")), false);
  assert.equal(
    fs
      .readdirSync(process.env.KIMEPOP_GUI_HOME, { recursive: true })
      .some((name) => name.endsWith("operations.json")),
    false,
  );
  const action = entry(scope, review);
  for (const invalid of [
    { name: "invoicing" },
    { name: "missing" },
    { id: randomUUID() },
    { page: "environment" },
    { revision: "other" },
    { selectionScope: "older" },
    { selection: ["orders", "invoicing"] },
    { direction: "deploy" },
    { version: "older" },
    { ...(await scopeFor(app, "production")) },
  ])
    await app.call("openRelease", { ...action, ...invalid }, 422);
  for (const invalid of [
    { selection: [] },
    { selection: ["orders", "orders"] },
    { selection: ["missing"] },
    { environment: "development" },
    { environment: "testing" },
    { environment: "Staging" },
    { environment: "other" },
    { revision: "stale" },
    { selectionScope: "" },
    { version: "stale" },
    { execute: true },
  ])
    await app.call("releaseSelection", { ...scope, ...invalid }, 422);
  const grant = await app.call("openRelease", action);
  assert.equal(grant.id, review.id);
  assert.equal(grant.workspaceTarget, "staging");
  assert.equal(grant.page, "releases");
  assert.equal(grant.name, "orders");
  const project = await app.request("/project", {}, 200, grant.session);
  assert.equal(project.design.name, "orders");
  for (const session of ["", grant.session])
    for (const [verb, data] of [
      ["releaseSelection", scope],
      ["openRelease", action],
    ])
      await app.request("/service", { action: "operations", verb, ...data }, 403, session);
  for (const task of ["start", "integration", "build", "execute"]) {
    const { version, ...local } = scope;
    await app.call("plan", { ...local, task }, 422);
  }
});

test("a stale release selection cannot follow another profile, service setting or copied owner", async (t) => {
  const app = await linked(t, "node");
  const scope = await scopeFor(app, "production", ["orders", "invoicing"]);
  const first = await app.call("releaseSelection", scope);
  assert.deepEqual(first.outside, []);
  const { selectionScope, ...profile } = scope;
  await app.call("profile", { ...profile, confirmed: true, id: randomUUID() });
  await app.call("openRelease", entry(scope, first), 422);
  await app.call("releaseSelection", scope, 422);
  const current = await scopeFor(app, "production", scope.selection);
  const review = await app.call("releaseSelection", current);
  assert.equal(review.profile, "saved");
  const target = entry(current, review, "invoicing");
  const grant = await app.call("openRelease", target);
  assert.equal(grant.workspaceTarget, "production");
  assert.equal((await app.request("/project", {}, 200, grant.session)).design.name, "invoicing");
  const config = await app.request("/settings", { action: "read" }, 200, grant.session);
  await app.request(
    "/settings",
    {
      action: "update",
      revision: config.revision,
      confirmed: true,
      values: { API_PREFIX: "/restricted-review" },
    },
    200,
    grant.session,
  );
  await app.call("openRelease", entry(current, review), 422);
  const edited = await app.call("releaseSelection", current);
  assert.ok(!JSON.stringify(edited).includes("restricted-review"));
  await app.call(
    "openRelease",
    { ...entry(current, edited), selection: [...scope.selection].reverse() },
    422,
  );
  const owner = path.join(app.root, "services/invoicing");
  const old = path.join(app.root, "old-folder");
  fs.renameSync(owner, old);
  fs.cpSync(old, owner, { recursive: true });
  await app.call("openRelease", entry(current, edited), 422);
});

test(
  "release checks use the matching local workspace and service receipts for both runtimes",
  {
    skip: !process.env.KIMEPOP_GO || process.env.KP_OPERATIONS_LIVE !== "1",
    timeout: 260000,
  },
  async (t) => {
    const app = await linked(t, "go");
    const scope = await scopeFor(app, "production", ["orders", "invoicing"]);
    const original = await app.call("releaseSelection", scope);
    const run = await app.run("validate", "testing", scope.selection);
    assert.equal(run.state, "Passed");
    await app.call("openRelease", entry(scope, original), 422);
    const report = await app.call("releaseSelection", scope);
    assert.deepEqual(
      report.rows.map((r) => r.runtime),
      ["node", "go"],
    );
    for (const row of report.rows) {
      const step = run.steps.find((s) => s.name === row.name);
      assert.deepEqual(row.checks, [
        { task: "validate", state: "Passed", environment: "testing", at: step.finished },
      ]);
      assert.ok(!JSON.stringify(report).includes(step.receipt));
      const grant = await app.call("openRelease", entry(scope, report, row.name));
      assert.equal((await app.request("/project", {}, 200, grant.session)).design.runtime, row.runtime);
    }
    const member = path.join(app.root, "services/orders");
    const registry = path.join(
      process.env.KIMEPOP_GUI_HOME,
      createHash("sha256").update(member).digest("hex"),
      "operations.json",
    );
    const raw = JSON.parse(fs.readFileSync(registry));
    const originalChild = raw.runs.find((r) => r.id === run.steps.find((s) => s.name === "orders").receipt);
    originalChild.message = "private test output";
    originalChild.status = "Failed";
    fs.writeFileSync(registry, JSON.stringify(raw));
    await app.call("openRelease", entry(scope, report), 422);
    const changed = await app.call("releaseSelection", scope);
    assert.equal(changed.rows[0].checks[0].state, "Unconfirmed");
    assert.equal(changed.rows[1].checks[0].state, "Passed");
    assert.ok(!JSON.stringify(changed).includes("private test output"));
    originalChild.status = "Passed";
    delete raw.runFolders[originalChild.id];
    fs.writeFileSync(registry, JSON.stringify(raw));
    const legacy = await app.call("releaseSelection", scope);
    assert.equal(legacy.rows[0].checks[0].state, "Unconfirmed");
  },
);

test("rechecking an older receipt cannot replace a newer local result in a release review", async (t) => {
  const app = await linked(t, "node");
  const scope = await scopeFor(app, "staging");
  const earlier = await app.run("build", "development", scope.selection);
  const recent = await app.run("build", "testing", scope.selection);
  assert.equal(earlier.state, "Passed");
  assert.equal(recent.state, "Passed");
  const home = process.env.KIMEPOP_GUI_HOME;
  const dir = fs.readdirSync(home).find((entry) => entry.startsWith("workspace-"));
  const oldFile = path.join(home, dir, earlier.id + ".json");
  // Mirror a later reconciliation of that attempt, with identical receipt bytes.
  const after = new Date(recent.finished + 3000);
  fs.utimesSync(oldFile, after, after);
  const result = await app.call("releaseSelection", scope);
  assert.deepEqual(result.rows[0].checks, [
    { task: "build", environment: "testing", state: "Passed", at: recent.steps[0].finished },
  ]);
  assert.ok(
    (await app.call("read")).recent[0].id === recent.id,
    "Recent runs and setup reviews should preserve the original attempt order",
  );
  process.env.KIMEPOP_TENANT_MODE = "isolated";
  await app.call("openRelease", entry(scope, result), 422);
  await app.call("releaseSelection", scope, 422);
});
