const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const settings = require("../gui/settings");

for (const runtime of ["go", "node"]) {
  test(runtime + " pins the dedicated database and JWT scope and permits only key rotation", (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-scope-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    let busy = false;
    const design = { name: "catalog", runtime, database: "sqlite", nodeDatabase: "sqlite" };
    const open = () => settings({ root, stateDir: root, read: () => ({ design }), busy: () => busy });
    const state = open();
    const key = () => randomBytes(48).toString("hex");
    const secret = key();
    const profile = randomUUID();
    const bind = (changes = {}) =>
      state.handle({
        action: "bind-tenant",
        confirmed: true,
        revision: state.snapshot().revision,
        tenant: "east",
        issuer: "urn:east:iam",
        audience: "urn:east:catalog",
        profile,
        secret,
        ...changes,
      });
    assert.throws(() => bind());
    const c = state.config();
    c.profiles.push(
      { id: profile, name: "East storage", driver: "sqlite", uri: "east.db" },
      { id: randomUUID(), name: "West storage", driver: "sqlite", uri: "west.db" },
    );
    c.active = profile;
    state.save(state.snapshot().revision, c);
    for (const bad of [
      { confirmed: false },
      { profile: randomUUID() },
      { tenant: "" },
      { issuer: " " },
      { issuer: "urn:west:iam" },
      { audience: "urn:west:catalog" },
      { secret: "short" },
      { secret: " ".repeat(48) },
    ])
      assert.throws(() => bind(bad));
    design.enterprise = true;
    assert.throws(() => bind());
    design.enterprise = false;
    busy = true;
    assert.throws(() => bind());
    busy = false;
    const before = state.snapshot();
    const saved = bind();
    assert.equal(saved.binding.tenant, "east");
    assert.ok(!JSON.stringify(saved).includes(secret));
    assert.ok(!JSON.stringify(saved).includes("east.db"));
    assert.throws(() => bind({ revision: before.revision }));
    assert.throws(() => bind());
    const env = open().env();
    assert.ok(env.JWT_SECRET === secret);
    assert.equal(env.AUTH_MODE, "jwt");
    assert.equal(env.JWT_ISSUER, "urn:east:iam");
    assert.equal(env.DATABASE_URL, "east.db");
    const update = (values) =>
      state.handle({ action: "update", confirmed: true, revision: saved.revision, values });
    for (const values of [
      { JWT_SECRET: "" },
      { JWT_SECRET: " ".repeat(32) },
      { TENANT_ID: "west" },
      { JWT_ISSUER: "other" },
      { JWT_AUDIENCE: "" },
      { AUTH_MODE: "" },
    ])
      assert.throws(() => update(values));
    for (const edit of [
      (x) => (x.active = x.profiles[1].id),
      (x) => (x.profiles[0].uri = "other.db"),
      (x) => delete x.binding,
      (x) => x.profiles.push({ ...x.profiles[0] }),
      (x) => (x.binding.tenant = "west"),
    ]) {
      const next = state.config();
      edit(next);
      assert.throws(() => state.save(saved.revision, next));
    }
    const rotated = key();
    const after = update({ JWT_SECRET: rotated });
    assert.ok(open().env().JWT_SECRET === rotated);
    assert.ok(!JSON.stringify(after).includes(rotated));
    assert.deepEqual(after.binding, saved.binding);
    const changed = state.config();
    changed.binding.issuer = changed.values.JWT_ISSUER = "urn:east:unexpected";
    const tampered = state.config();
    fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify(changed));
    assert.throws(() => open().env());
    tampered.active = tampered.profiles[1].id;
    fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify(tampered));
    assert.throws(() => open().env());
  });
}

test("issuer links require one reviewed consumer, a supported provider and the full grant catalog", (t) => {
  const { canIssue, match, linked } = require("../gui/tenant-identity");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-issuer-scope-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".kimepop"));
  fs.writeFileSync(path.join(root, ".kimepop/consumer-permissions.json"), JSON.stringify(["product:read"]));
  const provider = {
    name: "identity",
    runtime: "go",
    database: "sqlite",
    modules: ["users", "roles", "sessions"].map((name) => ({ name, domain: "iam" })),
  };
  const design = { name: "catalog", runtime: "node", nodeDatabase: "sqlite" };
  const input = {
    tenant: "east",
    purpose: "orders",
    consumerService: "catalog",
    secret: randomBytes(48).toString("hex"),
  };
  const deployment = {
    id: randomUUID(),
    tenant: "east",
    purpose: "orders",
    service: "catalog",
    runtime: "node",
    status: "complete",
  };
  const values = {
    AUTH_MODE: "jwt",
    KIMEPOP_TENANT_MODE: "isolated",
    TENANT_ID: "east",
    SERVICE_PURPOSE: "orders",
    JWT_ISSUER: "urn:kimepop:east:issuer",
    JWT_AUDIENCE: "urn:kimepop:east:service:catalog",
    JWT_SECRET: input.secret,
  };
  const peer = {
    root: path.join(root, "app"),
    read: () => ({ design, deployment }),
    origin: () => "http://127.0.0.1:9000",
    env: () => values,
  };
  const routes = [{ permission: "product:read" }, { permission: "console:audit", synthetic: true }];
  const review = (peers = [peer], extra = []) =>
    match(
      peers,
      () => JSON.stringify(["product:read"]),
      () => ({ routes: [...routes, ...extra] }),
      root,
      provider,
      input,
    );
  const issuer = { ...review(), status: "complete" };
  assert.equal(linked(peer.root, design, deployment, issuer), true);
  assert.equal(linked(peer.root, design, { ...deployment, id: randomUUID() }, issuer), false);
  assert.equal(linked(peer.root, design, deployment, undefined), false);
  assert.equal(linked(peer.root, design, undefined, issuer), false);
  assert.equal(linked(peer.root, design, undefined, undefined), true);
  assert.throws(() => review([peer, { ...peer, root: path.join(root, "copy") }]));
  assert.throws(() => review([{ ...peer, origin: () => null }]));
  assert.throws(() => review([{ ...peer, env: () => ({ ...values, SERVICE_PURPOSE: "shipments" }) }]));
  assert.throws(() => review(undefined, [{ permission: "console:audit" }]));
  assert.throws(() => review(undefined, [{ permission: "product:create" }]));
  assert.ok(!JSON.stringify(issuer).includes(input.secret));
  assert.equal(canIssue(root, { ...provider, database: "oracle" }), false);
  assert.equal(canIssue(root, { ...provider, runtime: "node", nodeDatabase: "sqlserver" }), false);
  assert.equal(canIssue(root, { ...provider, runtime: "node", nodeDatabase: "mongodb" }), true);
});
