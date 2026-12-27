const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { randomUUID } = require("node:crypto");
const dbHost = require("../gui/database");
const { readJSON, writeJSON } = require("../gui/settings");
function seed(file, value = 7) {
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE fixture(n INTEGER)");
  db.prepare("INSERT INTO fixture VALUES(?)").run(value);
  db.close();
}
function fixture(t, runtime, tenant = false) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-recovery-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "demo"),
    stateDir = path.join(dir, "private");
  for (const p of [root, stateDir]) fs.mkdirSync(p, { mode: 0o700 });
  const file = tenant ? path.join(stateDir, "service.db") : path.join(root, "app.db");
  seed(file);
  const design = { runtime, database: "sqlite", nodeDatabase: "sqlite", modules: [] };
  const ctx = { root, stateDir, read: () => ({ design, revision: "test" }), busy: () => false };
  const settings = require("../gui/settings")(ctx);
  const deployment = tenant
    ? { tenant: "north", id: randomUUID(), driver: "sqlite", service: "items" }
    : undefined;
  let database = file;
  const open = () => {
    const host = dbHost({
      ...ctx,
      settings,
      deployment,
      env: () => ({ ...settings.env(), DATABASE_URL: database }),
    });
    return (action, params = {}) =>
      host.handle({ action, revision: settings.snapshot().revision, ...params });
  };
  const send = open();
  const commit = (plan) => send("commit", { confirmed: true, id: plan.id });
  const backup = async () => commit(await send("prepare", { operation: "backup" }));
  return {
    root,
    stateDir,
    file,
    send,
    open,
    commit,
    backup,
    settings,
    deployment,
    move: (p) => (database = p),
  };
}
for (const runtime of ["go", "node"]) {
  test(
    runtime + " backup detects a swapped source and refuses a different same-named database",
    async (t) => {
      const { file, stateDir, send, commit, backup, move } = fixture(t, runtime);
      const initial = await backup();
      const plan = await send("prepare", { operation: "backup" });
      fs.renameSync(file, file + ".old");
      seed(file, 99);
      await assert.rejects(commit(plan), /source|database changed/i);
      assert.equal(fs.existsSync(path.join(stateDir, plan.id + ".snapshot")), false);
      const other = path.join(stateDir, "app.db");
      seed(other, 33);
      move(other);
      assert.equal((await send("read")).history[0].restorable, false);
      await assert.rejects(
        send("prepare", { operation: "restore", backup: initial.id, target: "attempt" }),
        /source|profile/i,
      );
    },
  );
  test(runtime + " tenant source cannot drift on a same-profile restore", async (t) => {
    const { send, commit, backup, deployment } = fixture(t, runtime, true);
    const original = await backup();
    const restore = { operation: "restore", target: "rehearsal", backup: original.id };
    const plan = await send("prepare", restore);
    deployment.tenant = "west";
    await assert.rejects(commit(plan), /source|settings|tenant/i);
    await assert.rejects(send("prepare", restore), /source|profile/i);
  });
  test(
    runtime +
      " restores private bytes after source loss, refuses preexisting destination and corrupted snapshot",
    async (t) => {
      const { file, stateDir, send, commit, backup, settings } = fixture(t, runtime);
      const original = await backup();
      fs.unlinkSync(file);
      const restore = { operation: "restore", target: "rehearsal", backup: original.id };
      const first = await send("prepare", restore);
      const occupied = path.join(stateDir, first.id + ".db");
      fs.writeFileSync(occupied, "retain this");
      await assert.rejects(commit(first), /target|destination|exists/i);
      assert.equal(fs.readFileSync(occupied, "utf8"), "retain this");
      assert.equal(settings.config().profiles.length, 0);
      const next = await send("prepare", restore);
      const success = await commit(next);
      assert.equal(success.status, "complete");
      assert.equal(settings.config().active, "");
      const copy = new DatabaseSync(settings.config().profiles[0].uri, { readOnly: true });
      assert.equal(copy.prepare("select n from fixture").get().n, 7);
      copy.close();
      assert.equal(fs.existsSync(file), false);
      await assert.rejects(send("prepare", restore), /unused/);
      const third = await send("prepare", { ...restore, target: "alternate" });
      fs.appendFileSync(path.join(stateDir, original.id + ".snapshot"), "corrupt");
      await assert.rejects(commit(third), /checksum/);
      assert.equal(settings.config().profiles.length, 1);
    },
  );
  for (const operation of ["backup", "restore"])
    test(
      runtime + " interrupted " + operation + " can reconcile a verified result once, without another write",
      async (t) => {
        const { stateDir, send, commit, backup, settings, open } = fixture(t, runtime);
        const original = await backup();
        const plan = await send("prepare", { operation, backup: original.id, target: "rehearsal" });
        const journal = path.join(stateDir, "backups.json"),
          rename = fs.renameSync;
        let interrupted = 0;
        fs.renameSync = (from, to) => {
          if (to === journal && readJSON(from, [])[0]?.status === "complete" && !interrupted++)
            throw Error("simulated process interruption");
          return rename(from, to);
        };
        try {
          await commit(plan).catch(() => {});
        } finally {
          fs.renameSync = rename;
        }
        assert.equal(interrupted, 1);
        const host = open();
        const id = plan.id;
        assert.equal((await host("status", { id })).status, "complete");
        assert.equal((await host("status", { id })).status, "complete");
        assert.equal(
          (await host("read")).history.filter((r) => r.id === id && r.status === "complete").length,
          1,
        );
        assert.equal(settings.config().profiles.length, operation === "restore" ? 1 : 0);
        assert.equal(
          fs.readdirSync(stateDir).filter((f) => f.endsWith(".snapshot")).length,
          operation === "backup" ? 2 : 1,
        );
        await assert.rejects(commit(plan));
        const fake = { ...plan, id: randomUUID(), status: "running", time: new Date().toISOString() };
        writeJSON(journal, [fake, ...readJSON(journal, [])]);
        assert.equal((await host("status", { id: fake.id })).status, "unconfirmed");
        await assert.rejects(host("status", { id: [fake.id] }));
      },
    );
}

test("Recovery scope excludes passwords and blocks a runtime tenant, host, or profile switch", () => {
  const settings = {
    root: "/demo",
    runtime: "node",
    driver: "postgres",
    profile: "local",
    environment: { TENANT_ID: "east", JWT_AUDIENCE: "billing" },
  };
  const config = { host: "localhost", port: 5543, database: "fixture", password: "first" };
  const before = dbHost.recoveryScope({ ...settings, config });
  const check = (x) => dbHost.recoveryScope({ ...settings, config, ...x });
  assert.equal(before, check({ config: { ...config, password: "second" } }));
  for (const update of [
    { environment: { ...settings.environment, TENANT_ID: "west" } },
    { config: { ...config, host: "example.invalid" } },
    { profile: "different" },
  ])
    assert.notEqual(before, check(update));
});
test("A damaged checkpoint and a changed submitted receipt cannot silently authorize another target", async (t) => {
  const { stateDir, send, commit, backup, open } = fixture(t, "go");
  const plan = await send("prepare", {
    operation: "restore",
    backup: (await backup()).id,
    target: "disaster",
  });
  const journal = path.join(stateDir, "backups.json"),
    rename = fs.renameSync;
  let interrupted = 0;
  fs.renameSync = (from, to) => {
    if (to === journal && readJSON(from, [])[0]?.status === "complete" && !interrupted++)
      throw Error("simulated process interruption");
    return rename(from, to);
  };
  try {
    assert.equal((await commit(plan)).status, "unconfirmed");
  } finally {
    fs.renameSync = rename;
  }
  const sidecar = path.join(stateDir, plan.id + ".completed");
  const proof = readJSON(sidecar);
  const attempt = { id: plan.id };
  const host = open();
  writeJSON(sidecar, { ...proof, job: { ...proof.job, target: "aDifferentCopy" } });
  await assert.rejects(host("status", attempt), /receipt changed/);
  writeJSON(sidecar, proof);
  const history = readJSON(journal);
  writeJSON(
    journal,
    history.map((r, i) => (!i ? { ...r, target: "aDifferentCopy" } : r)),
  );
  await assert.rejects(host("status", attempt), /receipt changed/);
  writeJSON(journal, history);
  fs.appendFileSync(path.join(stateDir, plan.id + ".db"), "altered");
  await assert.rejects(host("status", attempt), /copy changed/);
});
test("A new manual backup cannot overwrite a snapshot file placed after review", async (t) => {
  const { stateDir, send, commit } = fixture(t, "node");
  const plan = await send("prepare", { operation: "backup" });
  const target = path.join(stateDir, plan.id + ".snapshot");
  seed(target, 77);
  const before = fs.readFileSync(target);
  await assert.rejects(commit(plan), /destination/);
  assert.deepEqual(fs.readFileSync(target), before);
  assert.equal((await send("read")).history.length, 0);
});
