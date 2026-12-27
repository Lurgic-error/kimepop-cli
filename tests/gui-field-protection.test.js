const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const settings = require("../gui/settings");

const makeKey = () => randomBytes(32).toString("base64");
function sample(t, runtime, driver) {
  for (const key of [
    "KIMEPOP_FIELD_KEY",
    "KIMEPOP_FIELD_KEYS",
    "KIMEPOP_FIELD_KEYS_FILE",
    "KIMEPOP_VAULT_TOKEN_FILE",
    "KIMEPOP_VAULT_ADDR",
    "KIMEPOP_VAULT_TOKEN",
    "KIMEPOP_VAULT_CIPHERTEXT",
    "KIMEPOP_VAULT_KEY",
  ]) {
    const original = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-key-check-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const design = {
    name: "ledger",
    runtime,
    database: driver,
    nodeDatabase: driver,
    modules: [{ name: "invoice", fields: [{ type: "encrypted", name: "memo" }] }],
  };
  const open = () => settings({ root, stateDir: root, read: () => ({ design }) });
  const view = () => open().handle({ action: "read" });
  const save = (value, revision = view().revision, other = {}) =>
    open().handle({
      action: "update",
      confirmed: true,
      revision,
      values: { ...other, KIMEPOP_FIELD_KEY: value },
    });
  return { root, design, open, view, save };
}

for (const runtime of ["go", "node"])
  for (const database of ["postgres", "sqlite", "mysql", "mongodb"]) {
    test(
      runtime + " " + database + " • the local field key reaches the launch environment exactly once",
      (t) => {
        const { root, open, view, save } = sample(t, runtime, database);
        const key = makeKey();
        const draft = view();
        assert.equal(draft.fieldProtection, "required");
        for (const wrong of [
          "",
          "x".repeat(32),
          randomBytes(33).toString("base64"),
          key.slice(0, -1),
          key + " ",
        ])
          assert.throws(() => save(wrong), /32 bytes/);
        assert.equal(view().revision, draft.revision);
        assert.throws(() => save(key, draft.revision, { JWT_SECRET: key }), /different key/);
        const stored = save(key);
        assert.equal(stored.fieldProtection, "configured");
        assert.equal(stored.secrets.includes("KIMEPOP_FIELD_KEY"), true);
        assert.equal(open().env().KIMEPOP_FIELD_KEY, key);
        assert.ok(!JSON.stringify([view(), stored]).includes(key));
        assert.equal(fs.statSync(path.join(root, "settings.json")).mode & 0o777, 0o600);
        for (const next of ["", key, makeKey()]) assert.throws(() => save(next), /preserve|rotation/i);
        assert.equal(open().env().KIMEPOP_FIELD_KEY, key);
        assert.throws(
          () =>
            open().handle({
              action: "update",
              revision: view().revision,
              confirmed: true,
              values: { JWT_SECRET: key },
            }),
          /different key/,
        );
        assert.equal(view().revision, stored.revision);
      },
    );
  }
test("reject unrelated, stale and externally managed protection updates without leaking inherited values", (t) => {
  const { root, design, view, save, open } = sample(t, "go", "postgres");
  const key = makeKey();
  const old = view().revision;
  design.modules[0].fields[0].type = "string";
  assert.equal(view().fieldProtection, undefined);
  assert.throws(() => save(key, old));
  design.modules[0].fields[0].type = "encrypted";
  fs.writeFileSync(path.join(root, ".env"), "KIMEPOP_FIELD_KEY=" + key + "\n", { mode: 0o600 });
  assert.equal(view().fieldProtection, "configured");
  assert.ok(!JSON.stringify(view()).includes(key));
  assert.equal(open().env().KIMEPOP_FIELD_KEY, key);
  assert.throws(() => save(makeKey(), old));
  process.env.KIMEPOP_FIELD_KEY = "malformed";
  assert.equal(view().fieldProtection, "invalid");
  assert.throws(() => save(key));
  delete process.env.KIMEPOP_FIELD_KEY;
  fs.unlinkSync(path.join(root, ".env"));
  process.env.KIMEPOP_FIELD_KEYS = "external-keyring";
  assert.equal(view().fieldProtection, "external");
  assert.throws(() => save(key));
  assert.ok(!JSON.stringify(view()).includes("external-keyring"));
  assert.ok(!fs.existsSync(path.join(root, "settings.json")));
});
test("local field key respects busy projects and stale settings revisions", (t) => {
  const { root, design, open, save, view } = sample(t, "node", "mysql");
  const key = makeKey(),
    { revision } = view();
  const input = { action: "update", revision, confirmed: true, values: { KIMEPOP_FIELD_KEY: key } };
  const active = settings({ root, stateDir: root, read: () => ({ design }), busy: () => true });
  assert.throws(() => active.handle(input), /Stop active/);
  const prior = open().handle({ ...input, values: { LOG_LEVEL: "warn" } });
  assert.throws(() => save(key, revision), /changed/);
  assert.equal(view().revision, prior.revision);
  assert.equal(open().env().KIMEPOP_FIELD_KEY, undefined);
});

test("a blank inherited field key permits setup but a mounted keyring or partial Vault configuration does not", (t) => {
  const { root, save, view, open, design } = sample(t, "go", "postgres");
  const key = makeKey();
  process.env.KIMEPOP_FIELD_KEY = "";
  assert.equal(view().fieldProtection, "required");
  for (const [name, value] of Object.entries({
    KIMEPOP_FIELD_KEYS_FILE: "private-file",
    KIMEPOP_VAULT_TOKEN_FILE: "private-token-file",
    KIMEPOP_VAULT_ADDR: "",
    KIMEPOP_VAULT_TOKEN: "opaque",
    KIMEPOP_VAULT_KEY: "protected",
  })) {
    process.env[name] = value;
    assert.equal(view().fieldProtection, "external", name);
    assert.throws(() => save(key), /migration/);
    if (value) assert.ok(!JSON.stringify(view()).includes(value));
    delete process.env[name];
  }
  design.enterprise = true;
  assert.equal(view().fieldProtection, "external");
  assert.throws(() => save(key), /migration/);
  assert.ok(!fs.existsSync(path.join(root, "settings.json")));
  design.enterprise = false;
  save(key);
  assert.equal(open().env().KIMEPOP_FIELD_KEY, key);
});
test("a settings update outside the environment form cannot discard an existing field key", (t) => {
  const { view, save, open } = sample(t, "go", "mysql");
  const key = makeKey();
  save(key);
  const saved = open().config();
  delete saved.values.KIMEPOP_FIELD_KEY;
  assert.throws(() => open().save(view().revision, saved), /migration/);
  assert.ok(open().env().KIMEPOP_FIELD_KEY === key);
});
