const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
test("private settings are revision-bound, validated and never reveal credentials", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-config-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const settings = require("../gui/settings")({
    root,
    stateDir: root,
    read: () => ({ design: { name: "test", runtime: "go", database: "sqlite" } }),
  });
  const initial = settings.handle({ action: "read" });
  assert.throws(() =>
    settings.handle({
      action: "update",
      revision: initial.revision,
      confirmed: true,
      values: { NODE_OPTIONS: "unsafe" },
    }),
  );
  assert.throws(() =>
    settings.handle({
      action: "update",
      revision: initial.revision,
      confirmed: true,
      values: { AUTH_MODE: "dev" },
    }),
  );
  const change = {
    action: "update",
    revision: initial.revision,
    confirmed: true,
    values: { JWT_ISSUER: "issuer", JWT_SECRET: "A".repeat(48) },
  };
  const result = settings.handle(change);
  assert(!JSON.stringify(result).includes("A".repeat(48)));
  assert.equal(settings.env().JWT_ISSUER, "issuer");
  assert.equal(settings.env().JWT_SECRET, "A".repeat(48));
  assert.throws(() => settings.handle(change));
  assert.equal(fs.statSync(path.join(root, "settings.json")).mode & 0o777, 0o600);
});

test("SQLite connection, verified backup and restore to a separate copy", async (t) => {
  const { DatabaseSync } = require("node:sqlite");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-restore-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const f = path.join(root, "test.db");
  const source = new DatabaseSync(f);
  t.after(() => source.close());
  source.exec("create table fixture(id integer); insert into fixture values (7)");
  const ctx = {
    root,
    stateDir: root,
    busy: () => false,
    read: () => ({ design: { name: "ledger", runtime: "go", database: "sqlite" } }),
  };
  const settings = require("../gui/settings")(ctx);
  const db = require("../gui/database")({ ...ctx, settings, env: settings.env });
  const send = (action, input = {}) =>
    db.handle({ action, revision: settings.snapshot().revision, confirmed: true, ...input });
  const result = await send("connect", { name: "Local test", uri: "test.db" });
  assert.equal(result.database, "test.db");
  assert(!JSON.stringify(settings.snapshot()).includes("test.db"));
  await assert.rejects(send("connect", { name: "No", uri: "../secret.db" }));
  const review = await send("prepare", { operation: "backup" });
  assert(!fs.existsSync(path.join(root, review.id + ".snapshot")));
  const receipt = await send("commit", { id: review.id });
  assert.equal(receipt.status, "complete");
  await assert.rejects(send("commit", { id: review.id }));
  source.exec("delete from fixture");
  const preview = await send("prepare", { operation: "restore", backup: receipt.id, target: "recovered" });
  const restored = await send("commit", { id: preview.id });
  assert.equal(restored.status, "complete");
  assert.equal(source.prepare("select count(*) as n from fixture").get().n, 0);
  const recovered = new DatabaseSync(settings.config().profiles.find((p) => p.name === "recovered").uri, {
    readOnly: true,
  });
  assert.equal(recovered.prepare("select id from fixture").get().id, 7);
  recovered.close();
  assert.equal((await send("status", { id: preview.id })).status, "complete");
  fs.appendFileSync(path.join(root, receipt.id + ".snapshot"), "damaged");
  await assert.rejects(
    send("prepare", { operation: "restore", target: "other", backup: receipt.id }),
    /checksum/,
  );
});
test("switching local settings or starting a service revokes a pending field plan", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-settings-approval-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cli = path.join(root, "cli.cjs");
  fs.writeFileSync(
    cli,
    'process.stdin.resume();console.log(JSON.stringify({target:"item",approval:"a",rows:[],issues:[]}))',
  );
  let revision = 1;
  const flow = require("../gui/migrations")(
    root,
    [process.execPath, cli],
    () => ({ revision: "base", design: { modules: [{ name: "item" }] } }),
    () => process.env,
    () => revision,
  );
  const preview = () => flow.preview({ target: "item", revision: "base", values: [] });
  const approve = (id) => flow.apply({ kind: "fields", id, actor: "operator", confirmed: true });
  const first = await preview();
  revision++;
  await assert.rejects(approve(first.id), /connection|settings/i);
  const second = await preview();
  revision = null;
  await assert.rejects(approve(second.id), /Stop/);
});
test("initialization refuses a database populated after review", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-init-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctx = {
    root,
    stateDir: root,
    busy: () => false,
    read: () => ({ design: { name: "demo", runtime: "go", database: "sqlite" } }),
  };
  const settings = require("../gui/settings")(ctx);
  const db = require("../gui/database")({ ...ctx, settings, env: settings.env, cli: ["unused"] });
  const send = (action, input = {}) =>
    db.handle({ action, revision: settings.snapshot().revision, confirmed: true, ...input });
  const plan = await send("prepare", { operation: "initialize" });
  const existing = new (require("node:sqlite").DatabaseSync)(path.join(root, "app.db"));
  existing.exec("create table private(id integer)");
  existing.close();
  await assert.rejects(send("commit", { id: plan.id }), /empty database/);
  assert.equal(fs.existsSync(path.join(root, "backups.json")), false);
});

test("Go IAM policy persists outside source, preserves its MFA key and rejects foreign configuration", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-settings-iam-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const design = {
    name: "inventory",
    runtime: "go",
    database: "sqlite",
    modules: ["users", "roles", "sessions"].map((name) => ({ name, domain: "iam" })),
  };
  const manager = () => require("../gui/settings")({ root, stateDir: root, read: () => ({ design }) });
  const state = manager();
  const save = (policy, revision = state.snapshot().revision) =>
    state.handle({ action: "update", revision, values: { AUTH_MODE: "jwt" }, confirmed: true, policy });
  const first = state.snapshot();
  const rules = { passwordLength: 16, sessionLimit: 3, passwordHistory: 4, idleMinutes: 20, enableMfa: true };
  for (const bad of [
    { sessionLimit: 0 },
    { sessionLimit: "2" },
    { idleMinutes: 50000 },
    { passwordLength: 10 },
    { passwordHistory: 11 },
    { enableMfa: "false" },
    { mfaKey: "override" },
  ]) {
    assert.throws(() => save({ ...rules, ...bad }));
  }
  design.runtime = "node";
  assert.throws(() => save(rules));
  design.runtime = "go";
  design.enterprise = true;
  assert.throws(() => save(rules));
  design.enterprise = false;
  const saved = save(rules);
  assert.throws(() => save(rules, first.revision));
  assert.equal(saved.policy.sessionLimit, 3);
  const { mfaKey } = JSON.parse(manager().env().KIMEPOP_ACCOUNT_POLICY);
  assert.equal(Buffer.from(mfaKey, "base64").length, 32);
  assert.ok(!JSON.stringify(saved).includes(mfaKey));
  assert.throws(() => save({ ...rules, enableMfa: false }));
  save({ ...rules, idleMinutes: 30 });
  assert.equal(JSON.parse(manager().env().KIMEPOP_ACCOUNT_POLICY).mfaKey, mfaKey);
  const origin = "https://localhost:4317";
  const setPasskeys = (passkeyOrigin, consoleOrigin = origin) =>
    state.handle({
      action: "update",
      confirmed: true,
      values: {},
      revision: state.snapshot().revision,
      policy: { ...rules, passkeyOrigin },
      consoleOrigin,
    });
  for (const invalid of [
    "https://example.test",
    "http://localhost:4317",
    origin + "/",
    origin + "?q",
    "https://localhost:71234",
  ])
    assert.throws(() => setPasskeys(invalid, invalid));
  assert.throws(() => setPasskeys(origin, "https://localhost:4318"));
  assert.equal(setPasskeys(origin).policy.passkeyOrigin, origin);
  assert.throws(() => setPasskeys(""));
  save({ ...rules, idleMinutes: 31 });
  const retained = JSON.parse(manager().env().KIMEPOP_ACCOUNT_POLICY);
  assert.equal(retained.passkeyOrigin, origin);
  assert.equal(retained.mfaKey, mfaKey);
  assert.equal(
    setPasskeys("https://localhost:4318", "https://localhost:4318").policy.passkeyOrigin,
    "https://localhost:4318",
  );
  const inherited = JSON.stringify({ sessionLimit: 4, mfaKey });
  fs.writeFileSync(path.join(root, ".env"), "KIMEPOP_ACCOUNT_POLICY='" + inherited + "'\n");
  assert.throws(() => manager().env(), /conflict/i);
  fs.renameSync(path.join(root, "settings.json"), path.join(root, "saved.json"));
  const locked = manager();
  assert.equal(locked.env().KIMEPOP_ACCOUNT_POLICY, inherited);
  assert.equal(locked.snapshot().policy.external, true);
  assert.ok(!JSON.stringify(locked.snapshot()).includes(mfaKey));
  assert.throws(() => save(rules));
});
