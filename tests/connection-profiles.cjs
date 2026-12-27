const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { randomUUID, randomBytes } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { UserError } = require("../utils/project");

function fixture(t, runtime) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-profile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const table = new DatabaseSync(path.join(root, "app.db"));
  table.exec("CREATE TABLE sample (id integer primary key); INSERT INTO sample VALUES (123)");
  table.close();
  const design = { name: "catalog", runtime, database: "sqlite", nodeDatabase: "sqlite" };
  const ctx = { root, stateDir: root, busy: () => false, read: () => ({ design, revision: "original" }) };
  const settings = require("../gui/settings")(ctx);
  const db = require("../gui/database")({ ...ctx, env: settings.env, settings });
  const read = () => settings.snapshot();
  const write = (action, body = {}) => {
    const update = { action, revision: read().revision, confirmed: true, changeId: randomUUID(), ...body };
    return settings.changes.run("database", update, () => db.handle(update));
  };
  const testProfile = (id) => db.handle({ action: "test", id, revision: read().revision });
  const database = (action, details = {}) =>
    db.handle({ action, revision: read().revision, confirmed: true, ...details });
  return { write, read, testProfile, root, settings, database };
}

test("incomplete service metadata never enables live storage comparison", async () => {
  const { eligible, inspect } = require("../gui/storage-comparison");
  for (const modules of [undefined, {}, [null], [{}], [{ fields: [null] }], [{ fields: [{}] }]]) {
    const design = { name: "catalog", runtime: "node", modules };
    assert.equal(eligible(design, {}), false);
    assert.deepEqual(await inspect("", design, "sqlite", "", {}), { finding: "restricted" });
  }
});

test("profile-only connections stay readable without enabling retry receipt maintenance", () => {
  const { supportsReceipts } = require("../gui/migrations");
  const enabled = { name: "invoice", behavior: { idempotencySeconds: 60 } };
  for (const runtime of ["go", "node"]) {
    const base = { runtime, database: "sqlite", nodeDatabase: "sqlite" };
    for (const modules of [undefined, null, {}, [null], [], [enabled, null], [{ behavior: enabled.behavior }]])
      assert.equal(supportsReceipts({ ...base, modules }), false);
    assert.equal(supportsReceipts({ ...base, modules: [{ ...enabled, domain: "iam" }] }), false);
    assert.equal(supportsReceipts({ ...base, modules: [enabled] }), true);
  }
});

for (const runtime of ["go", "node"]) {
  test(runtime + " a replacement SQLite file needs a new connection check even at the same path", async (t) => {
    const { write, read, testProfile, root, database } = fixture(t, runtime);
    const { active } = await write("connect", { name: "Local", uri: "app.db" });
    await testProfile(active);
    const state = await database("read");
    assert.equal(state.canReviewReceipts, undefined);
    const first = state.connection;
    assert.equal(first.state, "reachable");
    assert.ok(first.proof);
    const db = path.join(root, "app.db");
    fs.copyFileSync(db, db + ".restored");
    fs.renameSync(db + ".restored", db);
    assert.equal(read().active, active);
    const reset = (await database("read")).connection;
    assert.equal(reset.state, "untested");
    assert.equal(reset.proof, undefined);
    assert.ok(!JSON.stringify(reset).includes(root));
    await testProfile(active);
    const latest = (await database("read")).connection;
    assert.equal(latest.state, "reachable");
    assert.notEqual(latest.proof, first.proof);
  });
  test(
    runtime + " renaming preserves the completed backup and invalidates an older pending review",
    async (t) => {
      const { write, read, settings, database } = fixture(t, runtime);
      const { active } = await write("connect", { name: "Ledger", uri: "app.db" });
      const original = await database("prepare", { operation: "backup" });
      const copy = await database("commit", { id: original.id });
      assert.equal(copy.status, "complete");
      const restore = { operation: "restore", backup: original.id, target: "recovered" };
      const old = await database("prepare", restore);
      await write("rename", { id: active, name: "Ledger 2" });
      await assert.rejects(database("commit", { id: old.id }), UserError);
      const snapshot = await database("read");
      assert.equal(snapshot.canCompareVersions, false, "A profile alone cannot establish module scope");
      assert.equal(snapshot.history.find((item) => item.id === original.id).restorable, true);
      const fresh = await database("prepare", restore);
      assert.equal((await database("commit", { id: fresh.id })).status, "complete");
      const file = settings.config().profiles.find((p) => p.name === "recovered").uri;
      const store = new DatabaseSync(file, { readOnly: true });
      try {
        assert.equal(store.prepare("SELECT id FROM sample").get().id, 123);
      } finally {
        store.close();
      }
      assert.equal(read().active, active);
    },
  );
  test(
    runtime + " connection labels change independently of the profile, credentials and data",
    async (t) => {
      const { write, read, testProfile, root, settings } = fixture(t, runtime);
      const saved = await write("connect", { name: "First", uri: "app.db" });
      const oldId = saved.active;
      const previous = await write("connect", { name: "Second", uri: "app.db" });
      const active = previous.active;
      const changeId = randomUUID();
      const changed = await write("rename", { id: active, name: "Local sales", changeId });
      assert.notEqual(changed.revision, previous.revision);
      assert.equal(changed.active, active);
      assert.equal(settings.env().DATABASE_URL, "app.db");
      assert.equal(changed.profiles.find((r) => r.id === active).name, "Local sales");
      assert.equal(settings.changes.status({ action: "change-status", changeId }).status, "saved");
      assert.ok(!JSON.stringify(changed).includes("app.db"));
      await assert.rejects(
        write("rename", { id: oldId, name: "Old", revision: previous.revision }),
        UserError,
      );
      await assert.rejects(write("rename", { id: oldId, name: "local SALES" }), UserError);
      await assert.rejects(write("rename", { id: active, name: "Local sales", uri: "other.db" }), UserError);
      await assert.rejects(write("rename", { id: randomUUID(), name: "Unknown" }), UserError);
      await assert.rejects(write("rename", { id: "", name: "Environment" }), UserError);
      assert.equal(read().revision, changed.revision);
      assert.equal((await write("rename", { id: oldId, name: "Archive" })).active, active);
      assert.equal((await testProfile(oldId)).database, "app.db");
      const store = new DatabaseSync(path.join(root, "app.db"), { readOnly: true });
      try {
        assert.equal(store.prepare("SELECT * FROM sample").get().id, 123);
      } finally {
        store.close();
      }
    },
  );
  test(runtime + " refuses ambiguous profile selection and reserved labels", async (t) => {
    const { write, read, testProfile, settings, root } = fixture(t, runtime);
    const saved = await write("connect", { name: "Selected", uri: "app.db" });
    for (const id of [null, false, 0, {}, [], randomUUID()]) await assert.rejects(testProfile(id), UserError);
    for (const name of [undefined, null, [], {}, "Project environment", "project ENVIRONMENT", "Space "])
      await assert.rejects(write("connect", { name, uri: "app.db" }), UserError);
    assert.equal(read().revision, saved.revision);
    const valid = settings.config();
    for (const change of [
      (c) => {
        c.active = randomUUID();
      },
      (c) => {
        delete c.active;
      },
      (c) => {
        c.active = null;
      },
      (c) => {
        c.profiles[0].driver = "postgres";
      },
      (c) => {
        c.profiles.push({ ...c.profiles[0] });
      },
    ]) {
      const broken = structuredClone(valid);
      change(broken);
      fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify(broken));
      assert.throws(() => settings.env(), UserError);
    }
  });
  test(runtime + " dedicated tenant bindings cannot test or edit other connections", async (t) => {
    const { write, testProfile, settings } = fixture(t, runtime);
    const other = await write("connect", { name: "Other", uri: "app.db" });
    const profile = await write("connect", { name: "Tenant", uri: "app.db" });
    const binding = settings.handle({
      action: "bind-tenant",
      confirmed: true,
      revision: profile.revision,
      profile: profile.active,
      tenant: "east",
      issuer: "urn:east:issuer",
      audience: "urn:east:catalog",
      secret: randomBytes(44).toString("hex"),
    });
    assert.equal((await testProfile(profile.active)).database, "app.db");
    for (const id of [other.active, ""]) await assert.rejects(testProfile(id), UserError);
    await assert.rejects(write("activate", { id: other.active }), UserError);
    await assert.rejects(write("remove", { id: other.active }), UserError);
    await assert.rejects(write("rename", { id: other.active, name: "New label" }), UserError);
    assert.equal(settings.snapshot().revision, binding.revision);
  });
}
