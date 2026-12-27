// Disposable generated workspaces and the host's normal private configuration store.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const fixture = require("./workspace-fixture.cjs");

async function setup(t, runtime = "node", iam = "standalone") {
  const previous = process.env;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-local-access-"));
  process.env = require("../gui/operation-runtime").toolEnvironment(previous);
  Object.assign(process.env, { KIMEPOP_GUI_HOME: home, KIMEPOP_GO: previous.KIMEPOP_GO });
  t.after(() => {
    process.env = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const generated = await fixture(t, runtime, iam);
  const root = fs.realpathSync(generated.root);
  const service = (name) => path.join(root, "services", name);
  const consoleFor = (name) => {
    const dir = service(name);
    const cli =
      runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
    const { read } = require("../gui/project")(dir, cli);
    return require("../gui/console")(dir, cli, read);
  };
  const file = (name) => path.join(consoleFor(name).directory(), "settings.json");
  const settings = (name) => JSON.parse(fs.readFileSync(file(name), "utf8"));
  const { revision } = await generated.read();
  const invoke = (data, expected, token) =>
    generated.request("/workspace-access", { revision, ...data }, expected, token);
  const states = async () => {
    const { services } = await invoke({ action: "list" });
    return Object.fromEntries(services.map((s) => [s.name, s.status]));
  };
  const propose = async (name) => {
    const review = await invoke({ action: "review", name });
    assert.deepEqual(Object.keys(review).sort(), ["audience", "id", "issuer", "name", "owner"]);
    assert.equal(review.name, name);
    const changeId = randomUUID();
    return {
      review,
      apply: { action: "apply", name, review: review.id, confirmed: true, changeId },
      status: { action: "status", name, changeId },
    };
  };
  return { ...generated, root, service, file, settings, consoleFor, revision, invoke, states, propose };
}

for (const runtime of ["node", "go"]) {
  test(runtime + " local access enrolls only the named service and keeps one private receipt", async (t) => {
    const { states, file, propose, invoke, settings, pick, consoleFor } = await setup(t, runtime);
    assert.deepEqual(await states(), {
      identity: "available",
      catalog: "needsIssuer",
      vendors: "needsIssuer",
    });
    await invoke({ action: "review", name: "vendors" }, 422);
    const owner = await propose("identity");
    assert.equal(owner.review.owner, "identity");
    assert.notEqual(owner.review.issuer, owner.review.audience);
    assert.equal(fs.existsSync(file("identity")), false);
    assert.deepEqual(await invoke(owner.status), { status: "unreceived" });
    assert.deepEqual(await invoke(owner.apply), { status: "saved" });
    const saved = settings("identity");
    const key = saved.values.JWT_SECRET;
    assert.equal(Buffer.from(key, "base64url").length, 48);
    assert.equal(saved.changes.length, 1);
    assert.equal(saved.latestChange, owner.apply.changeId);
    assert.equal(saved.values.AUTH_MODE, "jwt");
    assert.equal(saved.values.JWT_ISSUER, owner.review.issuer);
    assert.equal(saved.values.JWT_AUDIENCE, owner.review.audience);
    assert.equal(fs.statSync(file("identity")).mode & 0o077, 0);
    assert.equal(fs.existsSync(file("vendors")), false);
    assert.deepEqual(await states(), { identity: "ready", catalog: "available", vendors: "available" });
    assert.deepEqual(await invoke(owner.status, 200, await pick()), { status: "saved" });
    await invoke(owner.apply, 422);
    assert.equal(settings("identity").changes.length, 1);
    const link = await propose("vendors");
    assert.equal(link.review.issuer, owner.review.issuer);
    assert.equal(link.review.audience, owner.review.audience);
    assert.equal(JSON.stringify(link).includes(key), false);
    assert.deepEqual(await invoke(link.apply), { status: "saved" });
    assert.deepEqual(await invoke(link.status, 200, await pick()), { status: "saved" });
    assert.ok(settings("vendors").values.JWT_SECRET === key);
    assert.equal(fs.existsSync(file("catalog")), false);
    assert.deepEqual(await states(), { identity: "ready", catalog: "available", vendors: "ready" });
    const client = consoleFor("vendors");
    t.after(() => client.close());
    const snap = await client.handle("settings", { action: "read" });
    assert.equal(snap.values.JWT_ISSUER, owner.review.issuer);
    assert.ok(client.env().JWT_SECRET === key);
    assert.equal(JSON.stringify([snap, await invoke({ action: "list" })]).includes(key), false);
    await client.handle("settings", {
      action: "update",
      revision: snap.revision,
      confirmed: true,
      values: { LOG_LEVEL: "trace" },
      changeId: randomUUID(),
    });
    assert.deepEqual(await invoke(link.status), { status: "newer" });
    assert.equal((await states()).vendors, "ready");
  });
}

test("replacement folders and retired signing controls never inherit local trust", async (t) => {
  const { service, settings, file, states, invoke, propose, consoleFor, root } = await setup(t);
  const owner = await propose("identity");
  await invoke(owner.apply);
  const admin = consoleFor("identity");
  t.after(() => admin.close());
  const update = async (values) => {
    const { revision } = await admin.handle("settings", { action: "read" });
    return admin.handle("settings", {
      action: "update",
      confirmed: true,
      revision,
      values,
      changeId: randomUUID(),
    });
  };
  const pathToIssuer = service("identity");
  const previous = path.join(root, "original");
  fs.renameSync(pathToIssuer, previous);
  fs.cpSync(previous, pathToIssuer, { recursive: true });
  assert.notEqual((await states()).identity, "ready");
  assert.throws(() => admin.env());
  await invoke({ action: "review", name: "vendors" }, 422);
  fs.rmSync(pathToIssuer, { recursive: true });
  fs.renameSync(previous, pathToIssuer);
  assert.equal((await states()).identity, "ready");
  const link = await propose("vendors");
  const initial = settings("identity").values.JWT_SECRET;
  await update({ JWT_SECRET: randomUUID() });
  await update({ JWT_SECRET: initial });
  assert.notEqual((await states()).identity, "ready");
  await invoke(link.apply, 422);
  assert.deepEqual(await invoke(link.status), { status: "failed" });
  assert.equal(fs.existsSync(file("vendors")), false);
  await invoke({ action: "review", name: "vendors" }, 422);
  const marker = settings("identity").workspaceAccess;
  assert.ok(marker.retired);
  await assert.rejects(update({ workspaceAccess: JSON.stringify(marker) }));
  // Restoring a key must not remove the local-only use restriction.
  process.env.NODE_ENV = "production";
  assert.throws(() => admin.env());
  process.env.NODE_ENV = "test";
  await update({ JWT_SECRET: randomUUID() });
  process.env.NODE_ENV = "production";
  assert.equal(admin.env().NODE_ENV, "production");
});

test("workspace access never imports existing credentials, inherited controls or protected tenants", async (t) => {
  const { service, file, invoke, propose, states, consoleFor } = await setup(t, "go", "embedded");
  assert.equal((await states()).catalog, "available");
  const envfile = path.join(service("catalog"), ".env");
  for (const key of [
    "JWT_SECRET_FILE",
    "JWT_REFRESH_SECRET",
    "KIMEPOP_IAM_ORIGIN",
    "KIMEPOP_TENANT_MODE",
    "KIMEPOP_ACCOUNT_POLICY",
    "AUTH_MODE",
    "JWT_ISSUER",
    "SERVICE_PURPOSE",
    "KIMEPOP_CONSOLE_IAM",
    "TENANT_ID",
    "OIDC_DISCOVERY",
  ]) {
    fs.writeFileSync(envfile, key + "=PRIVATE_FIXTURE_VALUE\n");
    const list = await invoke({ action: "list" });
    assert.ok(!JSON.stringify(list).includes("PRIVATE_FIXTURE_VALUE"));
    assert.equal(list.services.find((s) => s.name === "catalog").status, "manual", key);
  }
  fs.unlinkSync(envfile);
  fs.symlinkSync(path.join(service("catalog"), "missing"), envfile);
  assert.equal((await states()).catalog, "blocked");
  fs.unlinkSync(envfile);
  process.env.JWT_SECRET = randomUUID();
  await invoke({ action: "review", name: "catalog" }, 422);
  delete process.env.JWT_SECRET;
  process.env.APP_ENV = "production";
  await invoke({ action: "review", name: "catalog" }, 422);
  delete process.env.APP_ENV;
  const deployments = path.join(path.dirname(file("catalog")), "deployments");
  fs.mkdirSync(deployments);
  fs.mkdirSync(path.join(deployments, randomUUID()));
  assert.equal((await states()).catalog, "blocked");
  fs.rmSync(deployments, { recursive: true });
  const proposal = await propose("catalog");
  const admin = consoleFor("catalog");
  t.after(() => admin.close());
  const { revision } = await admin.handle("settings", { action: "read" });
  const existing = randomUUID();
  await admin.handle("settings", {
    action: "update",
    revision,
    confirmed: true,
    values: { AUTH_MODE: "jwt", JWT_SECRET: existing },
  });
  await invoke(proposal.apply, 422);
  assert.deepEqual(await invoke(proposal.status), { status: "failed" });
  assert.equal((await states()).catalog, "manual");
  assert.ok(admin.env().JWT_SECRET === existing);
  await invoke({ action: "review", name: "vendors" }, 422);
  assert.equal(fs.existsSync(file("vendors")), false);
});

test("confirmation, review, session and operation identity cannot be substituted", async (t) => {
  const { root, service, file, invoke, propose, states, pick, read } = await setup(t);
  for (const data of [
    { action: "list", unexpected: true },
    { action: "review", name: "../identity" },
    { action: "review", name: ["identity"] },
    { action: "status", name: "identity", changeId: "bad" },
  ])
    await invoke(data, 422);
  const owner = await propose("identity");
  for (const extra of [
    { confirmed: false },
    { name: "vendors" },
    { changeId: "bad" },
    { secret: randomUUID() },
    { review: randomUUID() },
  ])
    await invoke({ ...owner.apply, ...extra }, 422);
  await invoke(owner.apply, 422, await pick());
  assert.equal(fs.existsSync(file("identity")), false);
  await invoke(owner.apply);
  const selected = await propose("vendors");
  const env = path.join(service("vendors"), ".env");
  fs.writeFileSync(env, "AUTH_MODE=dev\n");
  await invoke(selected.apply, 422);
  assert.deepEqual(await invoke(selected.status), { status: "failed" });
  fs.unlinkSync(env);
  const plan = await propose("vendors");
  const lock = path.join(path.dirname(file("identity")), "operations.lock");
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, token: randomUUID() }));
  assert.equal((await states()).vendors, "blocked");
  await invoke(plan.apply, 422);
  fs.unlinkSync(lock);
  const fresh = await propose("vendors");
  const source = path.join(service("vendors"), "edit.md");
  fs.writeFileSync(source, "authored");
  await invoke(fresh.apply, 422);
  assert.deepEqual(await invoke(owner.status), { status: "newer" });
  fs.unlinkSync(source);
  assert.equal(fs.existsSync(file("vendors")), false);
  const manifest = path.join(root, "services.json");
  const data = JSON.parse(fs.readFileSync(manifest));
  data.services.find((s) => s.name === "vendors").owns = [];
  fs.writeFileSync(manifest, JSON.stringify(data));
  const next = await read();
  assert.ok(next.drift);
  const drift = await invoke({ action: "list", revision: next.revision });
  assert.ok(drift.services.every((s) => s.status === "blocked"));
  await invoke({ action: "review", name: "vendors", revision: next.revision }, 422);
});

test("interrupted publication is reconciled after a new workspace session without another write", async (t) => {
  const { invoke, propose, file, settings, pick } = await setup(t);
  const owner = await propose("identity");
  const destination = file("identity");
  const rename = fs.renameSync;
  let published = 0;
  const broken = t.mock.method(fs, "renameSync", (from, to) => {
    rename(from, to);
    if (to === destination) {
      published++;
      throw Error("simulated lost acknowledgement");
    }
  });
  try {
    await invoke(owner.apply, 500);
  } finally {
    broken.mock.restore();
  }
  assert.equal(published, 1);
  assert.deepEqual(await invoke(owner.status, 200, await pick()), { status: "saved" });
  await invoke(owner.apply, 422);
  assert.equal(settings("identity").changes.length, 1);
  const named = await propose("vendors");
  const before = file("vendors");
  const denied = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === before) throw Error("simulated private storage failure");
    rename(from, to);
  });
  try {
    await invoke(named.apply, 422);
  } finally {
    denied.mock.restore();
  }
  assert.deepEqual(await invoke(named.status), { status: "failed" });
  assert.equal(fs.existsSync(before), false);
});

test("foreign markers, local policy secrets and structural replacements cannot enroll a consumer", async (t) => {
  const { root, invoke, propose, file, settings, states, consoleFor } = await setup(t);
  const owner = await propose("identity");
  await invoke(owner.apply);
  const registry = consoleFor("identity");
  t.after(() => registry.close());
  const next = await registry.handle("settings", { action: "read" });
  await registry.handle("settings", {
    action: "update",
    confirmed: true,
    revision: next.revision,
    changeId: randomUUID(),
    values: {},
    policy: { sessionLimit: 3, idleMinutes: 30, passwordHistory: 2, passwordLength: 17, enableMfa: true },
  });
  const policy = settings("identity").policy;
  assert.ok(policy.mfaKey);
  const review = await propose("vendors");
  await invoke(review.apply);
  assert.equal(settings("vendors").policy, undefined);
  assert.equal(JSON.stringify(settings("vendors")).includes(policy.mfaKey), false);
  assert.deepEqual(settings("identity").policy, policy);
  fs.copyFileSync(file("vendors"), file("catalog"));
  assert.notEqual((await states()).catalog, "ready");
  await invoke({ action: "review", name: "catalog" }, 422);
  const consumer = consoleFor("vendors");
  t.after(() => consumer.close());
  assert.ok(consumer.env().JWT_SECRET === settings("identity").values.JWT_SECRET);
  process.env.KIMEPOP_WORKLOAD_ISSUERS = "configured-externally";
  assert.throws(() => consumer.env());
  delete process.env.KIMEPOP_WORKLOAD_ISSUERS;
  const old = root + "-previous";
  fs.renameSync(root, old);
  try {
    fs.cpSync(old, root, { recursive: true });
    assert.throws(() => consumer.env());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.renameSync(old, root);
  }
});
