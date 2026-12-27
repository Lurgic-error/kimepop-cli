const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const deployments = require("../gui/tenant-deployments");
const settings = require("../gui/settings");

const key = () => randomBytes(32).toString("base64");

// Exercise the real tenant registry, file reservation and isolated settings.
// Simulate only source readiness markers and the database migration boundary.
function fixture(t, runtime) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-tenant-fields-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const markers = runtime === "go"
    ? {
        "internal/core/tenant_scope.go": "KIMEPOP_TENANT_MODE",
        "internal/core/auth_http.go": "tenantScopeMatches(auth, claims)",
      }
    : {
        "src/middleware/authenticate.js": "KIMEPOP_TENANT_MODE",
        "src/config/index.js": "process.env.KIMEPOP_TENANT_MODE === undefined",
        "src/core/iam/tenantScope.js": "function isolatedClaims(",
      };
  for (const [name, marker] of Object.entries(markers)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, marker);
  }
  const design = {
    runtime, name: "ledger", database: "sqlite", nodeDatabase: "sqlite",
    modules: [
      { name: "category", fields: [{ name: "title", type: "string" }] },
      { name: "invoice", fields: [{ name: "memo", type: "encrypted" }] },
    ],
  };
  const sourceKey = key();
  const read = () => ({ design, revision: "source-v1" });
  const parent = { directory: () => root, env: () => ({ KIMEPOP_FIELD_KEY: sourceKey }) };
  const dir = (record) => deployments.directory(root, record.id);
  const open = (deployment) => settings({ root, read, stateDir: dir(deployment), deployment });
  function update(record, values) {
    const state = open(record);
    return state.handle({ action: "update", confirmed: true, revision: state.snapshot().revision, values });
  }
  const migrations = [];
  const child = (record) => ({
    console: {
      handle(target, { action }) {
        assert.equal(target, "database");
        if (action === "read") return open(record).snapshot();
        if (action === "prepare") return { id: "review" };
        assert.equal(action, "commit");
        migrations.push(open(record).snapshot().fieldProtection);
        return { status: "complete" };
      },
      verifyDeploymentSchema() {},
      close() {},
    },
  });
  const session = () => deployments.registry(root, read, parent, child);
  const { handle } = session();
  const request = (tenant, secret = key()) => ({
    action: "review", tenant, secret, purpose: "billing", revision: read().revision,
  });
  async function create(tenant) {
    const input = request(tenant);
    const review = await handle(input);
    const commit = { ...input, id: review.id, action: "commit", confirmed: true };
    const result = await handle(commit);
    assert.equal(result.status, "complete");
    return { result, review, commit };
  }
  return { design, root, sourceKey, dir, open, update, handle, session, request, create, migrations };
}

for (const runtime of ["go", "node"]) {
  test(runtime + " provisions independent private field keys before tenant initialization", async (t) => {
    const { create, sourceKey, open, handle, dir, migrations } = fixture(t, runtime);
    const north = await create("north");
    const south = await create("south");
    assert.deepEqual(migrations, ["configured", "configured"]);
    const unique = new Set([sourceKey]);
    const responses = [await handle({ action: "list" })];
    for (const { result, review } of [north, south]) {
      const state = open(result);
      const env = state.env();
      const value = env.KIMEPOP_FIELD_KEY;
      const bytes = Buffer.from(value, "base64");
      assert.equal(bytes.length, 32);
      assert.ok(bytes.toString("base64") === value);
      assert.ok(state.config().values.KIMEPOP_FIELD_KEY === value);
      if (process.platform !== "win32") {
        assert.equal(fs.statSync(dir(result)).mode & 0o777, 0o700);
        assert.equal(fs.statSync(path.join(dir(result), "settings.json")).mode & 0o777, 0o600);
      }
      for (const secret of [value, env.JWT_SECRET, env.JWT_REFRESH_SECRET, env.ENCRYPTION_KEY]) {
        assert.ok(secret && !unique.has(secret));
        unique.add(secret);
      }
      responses.push(review, result, state.snapshot(), await handle({ action: "open", id: result.id }));
    }
    const payload = JSON.stringify(responses);
    for (const secret of unique) assert.ok(!payload.includes(secret));
  });

  test(runtime + " recovers a tenant receipt without replacing its configured field key", async (t) => {
    const { create, handle, dir, open, update, session, migrations } = fixture(t, runtime);
    const { result, commit } = await create("west");
    const value = open(result).env().KIMEPOP_FIELD_KEY;
    assert.ok(value);
    await assert.rejects(handle(commit), /Review the current tenant/);
    assert.throws(() => update(result, { KIMEPOP_FIELD_KEY: key() }), /Preserve the existing field key/);
    settings.writeJSON(path.join(dir(result), "deployment.json"), { ...result, status: "running" });
    const recovered = await session().handle({ action: "status", id: result.id });
    assert.equal(recovered.status, "complete");
    assert.ok(!JSON.stringify(recovered).includes(value));
    assert.ok(open(recovered).env().KIMEPOP_FIELD_KEY === value);
    assert.equal(migrations.length, 1);
  });
}

test("an existing tenant field key cannot become a sibling signing key", async (t) => {
  const { design, open, update, create, handle, request } = fixture(t, "go");
  design.modules.pop();
  const original = (await create("east")).result;
  const sibling = (await create("west")).result;
  assert.ok(open(original).env().KIMEPOP_FIELD_KEY === undefined);
  design.modules[0].fields.push({ name: "memo", type: "encrypted" });
  const existing = key();
  update(original, { KIMEPOP_FIELD_KEY: existing });
  await assert.rejects(handle(request("south", existing)), /signing key/);
  const originalRevision = open(sibling).snapshot().revision;
  assert.throws(() => update(sibling, { JWT_SECRET: existing }), /signing key/);
  assert.equal(open(sibling).snapshot().revision, originalRevision);
  assert.ok(open(original).env().KIMEPOP_FIELD_KEY === existing);
});

test("legacy tenant field keys cannot reuse a sibling signing or field key", async (t) => {
  const { design, open, update, create } = fixture(t, "node");
  const encrypted = design.modules.pop();
  const legacy = (await create("legacy")).result;
  design.modules.push(encrypted);
  const sibling = (await create("sibling")).result;
  const { JWT_SECRET, KIMEPOP_FIELD_KEY } = open(sibling).env();
  const before = open(legacy).snapshot();
  assert.equal(before.fieldProtection, "required");
  for (const secret of [JWT_SECRET, KIMEPOP_FIELD_KEY]) {
    assert.ok(secret);
    assert.throws(() => update(legacy, { KIMEPOP_FIELD_KEY: secret }), /field key/i);
    assert.equal(open(legacy).snapshot().revision, before.revision);
    assert.ok(open(legacy).env().KIMEPOP_FIELD_KEY === undefined);
  }
  const fresh = key();
  update(legacy, { KIMEPOP_FIELD_KEY: fresh });
  assert.ok(open(legacy).env().KIMEPOP_FIELD_KEY === fresh);
  assert.ok(open(sibling).env().KIMEPOP_FIELD_KEY === KIMEPOP_FIELD_KEY);
});

test("tenant field keys require confirmation and never override enterprise policy", async (t) => {
  const { design, root, handle, request, migrations } = fixture(t, "go");
  const input = request("north");
  const { id } = await handle(input);
  const commit = { ...input, action: "commit", id };
  await assert.rejects(handle(commit), /Review the current tenant/);
  design.enterprise = true;
  await assert.rejects(handle({ ...commit, confirmed: true }), /enterprise tenant policy/);
  await assert.rejects(handle(input), /enterprise tenant policy/);
  assert.deepEqual(fs.readdirSync(path.join(root, "deployments")), []);
  assert.equal(migrations.length, 0);
});
