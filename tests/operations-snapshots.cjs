const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
function fixture(t, runtime) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-job-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "demo"),
    stateDir = path.join(dir, "private");
  for (const target of [root, stateDir]) fs.mkdirSync(target, { mode: 0o700 });
  if (runtime === "go") fs.writeFileSync(path.join(root, "kimepop.json"), "{}");
  const file = path.join(root, "app.db");
  const db = new DatabaseSync(file);
  db.exec("create table example(name text); insert into example values ('fixture')");
  db.close();
  const design = {
    name: "demo",
    runtime,
    database: "sqlite",
    nodeDatabase: "sqlite",
    modules: [{ name: "ticket" }, { name: "team" }],
  };
  const read = () => ({ design, revision: "stable" });
  const ctx = { root, stateDir, read, cli: [], busy: () => false };
  const settings = require("../gui/settings")(ctx);
  const env = () => ({ ...settings.env(), DATABASE_URL: file });
  const service = require("../gui/operations")({ ...ctx, env, settings });
  t.after(() => service.close());
  const database = require("../gui/database")({ ...ctx, env, settings, busy: service.busy });
  const call = (action, parameters = {}) =>
    service.handle({ action, id: randomUUID(), revision: "stable", ...parameters });
  const wait = async (id) => {
    for (let i = 0; i < 100; i++) {
      const run = (await call("status")).runs.find((r) => r.id === id);
      if (run?.finished) return run;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw Error("Run did not settle");
  };
  const reopen = () => {
    const host = require("../gui/operations")({ ...ctx, env, settings });
    t.after(() => host.close());
    return host;
  };
  return { root, file, stateDir, call, database, settings, wait, service, reopen };
}
for (const runtime of ["go", "node"])
  test(runtime + " scheduled snapshots rotate only verified backups for their reviewed source", async (t) => {
    const { call, settings, database, stateDir, wait } = fixture(t, runtime);
    const revision = settings.snapshot().revision;
    const manual = await database.handle({ action: "prepare", operation: "backup", revision });
    assert.equal(
      (await database.handle({ action: "commit", id: manual.id, confirmed: true, revision })).status,
      "complete",
    );
    const target = await call("backupTarget");
    assert.equal(target.database, "app.db");
    const plan = {
      task: "backup",
      minutes: 30,
      keep: 2,
      destination: "Daily",
      binding: target.binding,
      confirmed: true,
    };
    for (const changes of [
      { keep: 1 },
      { keep: 21 },
      { destination: "../test" },
      { confirmed: false },
      { worker: true },
      { binding: "other" },
    ])
      await assert.rejects(call("schedule", { ...plan, ...changes }));
    const schedule = (await call("schedule", plan)).schedules[0].id;
    await assert.rejects(call("run", { task: "backup", confirmed: true }));
    const once = async () => {
      const id = randomUUID();
      const payload = { id, task: "backup", schedule, confirmed: true };
      await call("run", payload);
      await call("run", payload);
      const run = await wait(id);
      assert.equal(run.status, "Passed", run.message);
      assert.ok(run.backup);
      return run.backup;
    };
    const first = await once(),
      second = await once(),
      latest = await once();
    const history = (await database.handle({ action: "read" })).history;
    assert.deepEqual(history.map((r) => r.id).sort(), [manual.id, second, latest].sort());
    assert.equal(fs.existsSync(path.join(stateDir, first + ".snapshot")), false);
    assert.equal(fs.existsSync(path.join(stateDir, manual.id + ".snapshot")), true);
    const copy = await database.handle({
      action: "prepare",
      operation: "restore",
      revision,
      backup: latest,
      target: "inspect",
    });
    const result = await database.handle({ action: "commit", revision, id: copy.id, confirmed: true });
    assert.equal(result.status, "complete");
    const restored = new DatabaseSync(path.join(stateDir, copy.id + ".db"), { readOnly: true });
    assert.equal(restored.prepare("select * from example").get().name, "fixture");
    restored.close();
    const cfg = settings.config();
    cfg.values.LOG_LEVEL = "warn";
    settings.save(settings.snapshot().revision, cfg);
    await assert.rejects(call("run", { task: "backup", confirmed: true, schedule }), /changed/);
    assert.equal((await database.handle({ action: "read" })).history.length, 4);
  });
test("event filters require known modules and approved actions", async (t) => {
  const { call } = fixture(t, "go");
  for (const p of [
    { modules: ["missing"] },
    { modules: ["ticket", "ticket"] },
    { modules: ["ticket"], match: "code" },
  ])
    await assert.rejects(call("notify", { events: ["domain"], ...p }));
  const result = await call("notify", {
    events: ["domain"],
    modules: ["ticket"],
    filter: "created",
    match: "suffix",
  });
  assert.deepEqual(result.eventModules, ["ticket"]);
  assert.equal(result.match, "suffix");
});

test("worker checks scheduled copies and damaged retention never removes a prior snapshot", async (t) => {
  const { call, stateDir, wait } = fixture(t, "node");
  const { binding } = await call("backupTarget");
  const schedule = (
    await call("schedule", {
      task: "backup",
      keep: 2,
      destination: "Weekday",
      minutes: 5,
      binding,
      confirmed: true,
    })
  ).schedules[0].id;
  const once = async () => {
    const id = randomUUID();
    await call("run", { task: "backup", schedule, confirmed: true, id });
    return wait(id);
  };
  const first = await once(),
    second = await once();
  const verify = () => require("../gui/operation-worker").verify(stateDir, "backupCheck", {});
  assert.match(await verify(), /^2 saved/);
  const firstFile = path.join(stateDir, first.backup + ".snapshot");
  fs.appendFileSync(firstFile, "changed");
  await assert.rejects(verify());
  const failed = await once();
  assert.equal(failed.status, "Failed");
  assert.equal((await call("status")).schedules[0].enabled, false);
  for (const id of [first.backup, second.backup])
    assert.ok(fs.existsSync(path.join(stateDir, id + ".snapshot")));
});
test("backup schedule is bound to the actual file, revision and settings without credential exposure", async (t) => {
  const { call, settings, file, stateDir } = fixture(t, "go");
  const { binding } = await call("backupTarget");
  const schedule = (
    await call("schedule", {
      task: "backup",
      keep: 2,
      destination: "Daily",
      minutes: 10,
      binding,
      confirmed: true,
    })
  ).schedules[0].id;
  const run = () => call("run", { task: "backup", schedule, confirmed: true });
  fs.renameSync(file, file + ".old");
  fs.copyFileSync(file + ".old", file);
  await assert.rejects(run(), /changed/);
  fs.renameSync(file + ".old", file);
  const cfg = settings.config();
  const secret = randomUUID();
  cfg.values.JWT_SECRET = secret;
  settings.save(settings.snapshot().revision, cfg);
  await assert.rejects(run(), /changed/);
  assert.ok(!fs.readFileSync(path.join(stateDir, "operations.json"), "utf8").includes(secret));
  await assert.rejects(
    call("schedule", {
      task: "backup",
      keep: 2,
      destination: "Daily",
      minutes: 10,
      binding,
      confirmed: true,
      revision: "stale",
    }),
    /changed/,
  );
});
test("an interrupted owner must be reconciled without replaying a due backup", async (t) => {
  const { call, service, stateDir, reopen } = fixture(t, "node");
  const { binding } = await call("backupTarget");
  const schedule = (
    await call("schedule", {
      task: "backup",
      keep: 2,
      destination: "Nightly",
      minutes: 5,
      binding,
      confirmed: true,
    })
  ).schedules[0].id;
  await service.close();
  const store = path.join(stateDir, "operations.json");
  const saved = JSON.parse(fs.readFileSync(store));
  saved.schedules[0].next = Date.now() - 3600000;
  fs.writeFileSync(store, JSON.stringify(saved));
  const host = reopen();
  const status = () => host.handle({ action: "status" });
  for (let i = 0; i < 160; i++) {
    if ((await status()).runs.at(0)?.finished) break;
    await new Promise((ok) => setTimeout(ok, 70));
  }
  const report = await status();
  assert.equal(report.runs.length, 1);
  assert.equal(report.runs[0].status, "Passed");
  const savedId = report.runs[0].id;
  assert.ok(report.schedules[0].next > Date.now());
  await host.close();
  const interrupted = JSON.parse(fs.readFileSync(store));
  interrupted.runs[0].status = "Running";
  delete interrupted.runs[0].finished;
  delete interrupted.runs[0].backup;
  fs.writeFileSync(store, JSON.stringify(interrupted));
  const id = randomUUID(),
    marker = path.join(stateDir, "database-operation.lock");
  fs.writeFileSync(marker, JSON.stringify({ id, pid: 1900000000, started: Date.now() }));
  const recovered = reopen();
  const action = (action, p = {}) => recovered.handle({ action, revision: "stable", id: randomUUID(), ...p });
  const before = await action("status");
  assert.equal(before.schedules[0].enabled, false);
  assert.equal(before.backupLock?.id, id);
  assert.equal(before.runs[0].status, "Outcome unknown");
  await assert.rejects(action("recoverBackupLock", { confirmed: true, lock: randomUUID() }));
  await action("recoverBackupLock", { confirmed: true, lock: id });
  assert.equal(fs.existsSync(marker), false);
  const checked = await action("checkBackup", { run: savedId });
  assert.equal(checked.runs[0].status, "Passed");
  assert.equal(checked.runs[0].schedule, schedule);
  assert.equal(checked.runs.length, 1);
  assert.equal(checked.schedules[0].enabled, false);
});
