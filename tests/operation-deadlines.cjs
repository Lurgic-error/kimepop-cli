const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { randomUUID, createHash } = require("node:crypto");

const schedule = { first: "2026-01-01T08:30:00Z", minutes: 60, attempts: 3, version: 1 };
const id = "deadline-" + createHash("sha256").update("claim").digest("hex") + "-v1";
const policy = { version: 1, guards: [{ from: "draft", to: "approved", withinMinutes: 30 }] };
const moduleConfig = { name: "claim", behavior: { schedule, workflowPolicy: policy } };

test("Jobs refuses missing trust, expired profile, narrow-purpose services and unreviewed deadline writes", async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-ops-scope-"));
  const root = path.join(temp, "service");
  const stateDir = path.join(temp, "private");
  fs.mkdirSync(root);
  fs.mkdirSync(stateDir);
  const uri = path.join(root, "sample.db");
  fs.writeFileSync(uri, "");
  const env = { DB_DRIVER: "sqlite", DATABASE_URL: uri };
  const profile = { id: randomUUID(), name: "Local fixture", driver: "sqlite" };
  const config = { revision: "settings-a", profiles: [profile] };
  const project = { design: { name: "service", runtime: "node", nodeDatabase: "sqlite", modules: [moduleConfig] },
    revision: "source-a" };
  const ctx = { root, read: () => structuredClone(project), env: () => ({ ...env }), stateDir,
    settings: { snapshot: () => structuredClone(config) } };
  const ops = require("../gui/operations")(ctx);
  t.after(async () => {
    await ops.close();
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const plan = async () => (await ops.handle({ action: "status", deadlines: true })).deadlines;
  assert.match((await plan()).blocked, /active|connection/i);
  config.active = profile.id;
  const review = await plan();
  assert.equal(review.connection, "Local fixture");
  assert.equal(review.checks[0].id, id);
  assert.ok(review.binding);
  assert.equal(JSON.stringify(review).includes(uri), false);
  const attempt = async (patch = {}) => {
    const ticket = await ops.handle({ action: "reserveOperation", operation: "deadlines" });
    const op = { action: "deadlines", id: ticket.id, prepared: true, confirmed: true, version: 1,
      revision: project.revision, binding: review.binding, review: review.review, control: "activate", ...patch };
    await assert.rejects(ops.handle(op), /deadline|dedicated|connection|revision|confirm|profile|check|changed/i);
    const lookup = await ops.handle({ action: "lookup", id: ticket.id });
    assert.equal(lookup.state, "rejected");
    assert.equal(lookup.run, undefined);
  };
  await attempt({ confirmed: false });
  await attempt({ control: "serve" });
  await attempt({ control: "retry", job: id });
  await attempt({ control: "cancel", job: id + "0" });
  await attempt({ control: "activate", job: id });
  await attempt({ revision: "source-old" });
  for (const key of ["KIMEPOP_TENANT_MODE", "SERVICE_PURPOSE", "TENANT_ID"]) {
    env[key] = "scoped";
    assert.match((await plan()).blocked, /dedicated/i);
    await attempt();
    delete env[key];
  }
  config.revision = "settings-b";
  assert.notEqual((await plan()).binding, review.binding);
  await attempt();
  config.revision = "settings-a";
  fs.renameSync(uri, uri + ".old");
  fs.writeFileSync(uri, "");
  assert.notEqual((await plan()).binding, review.binding);
  await attempt();
  assert.equal((await ops.handle({ action: "status" })).runs.length, 0);
});

test("Jobs projects only known queue identities, public timing and bounded aggregate reports", () => {
  const { projectQueue, projectCounts } = require("../gui/operation-deadlines");
  const checks = [{ id, module: "claim", version: 1 }];
  const row = { ID: id, Kind: "deadlines", At: schedule.first, Next: schedule.first, Status: "waiting",
    Tries: 3, Attempt: 1, History: [{ Token: "private" }], Token: "private" };
  const status = projectQueue(JSON.stringify({ [id]: row }), checks);
  assert.equal(status[0].status, "waiting");
  assert.equal(status[0].module, "claim");
  assert.equal(JSON.stringify(status).includes("private"), false);
  assert.throws(() => projectQueue(JSON.stringify({ [id]: { ...row, ID: "unknown" } }), checks));
  assert.throws(() => projectQueue(JSON.stringify({ [id]: { ...row, Status: "other" } }), checks));
  assert.throws(() => projectQueue(JSON.stringify({ [id]: { ...row, Attempt: -1 } }), checks));
  assert.throws(() => projectQueue(JSON.stringify({ [id]: { ...row, Kind: "other" } }), checks));
  const report = { module: "claim", overdue: 0, needsReview: 2, checkedAt: schedule.first };
  assert.equal(projectCounts(JSON.stringify(report), checks).overdue, 0);
  for (const patch of [{ module: "unknown" }, { overdue: -1 }, { needsReview: false },
    { checkedAt: "invalid" }, { metadata: "private" }])
    assert.throws(() => projectCounts(JSON.stringify({ ...report, ...patch }), checks));
});

test("An automatic check needs a live operator, a due lease and the same approved service profile", async t => {
  const { automation, preview } = require("../gui/operation-deadlines");
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "kp-host-only-"));
  const root = path.join(parent, "service");
  fs.mkdirSync(root);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const file = path.join(root, "screen.db");
  fs.writeFileSync(file, "");
  const profile = { id: randomUUID(), name: "Test", driver: "sqlite" };
  const source = { revision: "source", ready: true,
    design: { name: "service", runtime: "node", nodeDatabase: "sqlite", modules: [moduleConfig] } };
  const settings = { revision: "profile", active: profile.id, profiles: [profile] };
  const ctx = { root, settings: { snapshot: () => settings }, read: () => source,
    env: () => ({ DB_DRIVER: "sqlite", DATABASE_URL: file }) };
  const data = { version: 1, runs: [] };
  const binding = preview(ctx, data).binding;
  data.deadlineStatus = { binding, at: 4, queue: [{
    id, module: "claim", status: "waiting", next: schedule.first, attempt: 0, attempts: 1,
  }] };
  const watcher = automation(ctx, data);
  const now = Date.parse(schedule.first);
  const operator = Symbol();
  const approve = () => {
    const request = { action: "deadlineAutomation", enabled: true, confirmed: true, prepared: true, binding,
      review: preview(ctx, data).review, revision: source.revision, version: data.version };
    watcher.check(request);
    watcher.update(request, operator);
  };
  assert.equal(watcher.next(now), undefined);
  assert.throws(() => watcher.check({ enabled: true, binding }));
  approve();
  assert.equal(watcher.next(now - 1), undefined);
  const command = watcher.next(now);
  assert.equal(command.action, "deadlines");
  assert.equal(command.control, "run-once");
  assert.equal(command.binding, binding);
  assert.equal(watcher.authorized(command), true);
  assert.equal(watcher.authorized({ ...command }), false, "a copied command cannot borrow the active approval");
  assert.equal(automation(ctx, data).next(now), undefined, "a host restart cannot resume consent");
  watcher.observe(Symbol());
  assert.equal(watcher.authorized(command), false);
  assert.equal(watcher.next(now), undefined);
  assert.match(watcher.status().reason, /operator/i);
  approve();
  source.revision = "changed";
  assert.equal(watcher.next(now), undefined);
  source.revision = "source";
  assert.equal(watcher.next(now), undefined);
  approve();
  settings.revision = "other";
  assert.equal(watcher.next(now), undefined);
  settings.revision = "profile";
  assert.equal(watcher.next(now), undefined);
  approve();
  const old = path.join(parent, "old");
  fs.renameSync(root, old);
  fs.mkdirSync(root);
  // Keep the database identity, URI, source and settings identical. A
  // replacement service folder still needs the operator's own approval.
  fs.linkSync(path.join(old, "screen.db"), file);
  assert.notEqual(preview(ctx, data).binding, binding);
  assert.equal(watcher.next(now), undefined);
  fs.rmSync(root, { recursive: true });
  fs.renameSync(old, root);
  assert.equal(watcher.next(now), undefined);
  approve();
  data.runs.push({ id: randomUUID(), kind: "deadlines", binding, started: 5, status: "Outcome unknown" });
  assert.equal(watcher.next(now), undefined);
  assert.match(watcher.status().reason, /status/i);
});

test("A new project session pauses the first operator's checks before opening another tool", async t => {
  const host = fs.mkdtempSync(path.join(os.tmpdir(), "kp-check-sessions-"));
  const prior = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(host, "console");
  const root = path.join(host, "service");
  fs.mkdirSync(root);
  const file = path.join(root, "screen.db");
  fs.writeFileSync(file, "");
  const read = () => ({
    ready: true, revision: "saved",
    design: { name: "service", runtime: "node", nodeDatabase: "sqlite", modules: [moduleConfig] },
  });
  const open = () => require("../gui/console")(root, [process.execPath], read);
  const first = open();
  const second = open();
  t.after(async () => {
    await first.close();
    await second.close();
    if (prior === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = prior;
    fs.rmSync(host, { recursive: true, force: true });
  });
  const profile = { id: randomUUID(), name: "Fixture", driver: "sqlite" };
  const settings = { revision: "saved", active: profile.id, profiles: [profile] };
  const ctx = { root, stateDir: first.directory(), read, settings: { snapshot: () => settings },
    env: () => ({ DB_DRIVER: "sqlite", DATABASE_URL: file }) };
  const registry = path.join(ctx.stateDir, "operations.json");
  const data = { version: 1, runs: [], schedules: [], receipts: [], files: [], releases: [], plugins: [],
    events: [], inbox: [], storage: { types: [] } };
  const { binding } = require("../gui/operation-deadlines").preview(ctx, data);
  data.deadlineStatus = { binding, at: 1, queue: [
    { id, module: "claim", status: "waiting", next: "2099-01-01T08:30:00Z" },
  ] };
  fs.writeFileSync(registry, JSON.stringify(data));
  require("../gui/operations")(ctx);
  const send = body => first.handle("operations", body);
  const check = async () => (await send({ action: "status", deadlines: true })).deadlines;
  const review = (await check()).review;
  const reservation = await send({ action: "reserveOperation", operation: "deadlineAutomation" });
  await send({ id: reservation.id, action: "deadlineAutomation", prepared: true, confirmed: true,
    version: 1, enabled: true, revision: "saved", binding, review });
  assert.equal((await check()).automation.enabled, true);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(registry)).deadlineAutomation).sort(), ["at", "paused"]);
  second.migrationHistory();
  const stopped = (await check()).automation;
  assert.equal(stopped.enabled, false);
  assert.match(stopped.reason, /operator/i);
  assert.equal((await send({ action: "status" })).runs.length, 0);
});

function serviceContext(t) {
  const host = fs.mkdtempSync(path.join(os.tmpdir(), "kp-deadline-service-"));
  t.after(() => fs.rmSync(host, { recursive: true, force: true }));
  const root = path.join(host, "service");
  const stateDir = path.join(host, "private");
  fs.mkdirSync(root);
  fs.mkdirSync(stateDir);
  const profile = { id: randomUUID(), name: "Fixture", driver: "sqlite" };
  const settings = { revision: "saved", active: profile.id, profiles: [profile] };
  const source = { revision: "source", ready: true,
    design: { name: "service", runtime: "node", nodeDatabase: "sqlite", modules: [moduleConfig] } };
  const env = { DB_DRIVER: "sqlite", DATABASE_URL: path.join(root, "original.db") };
  fs.writeFileSync(env.DATABASE_URL, "");
  const ctx = { root, stateDir, read: () => source, settings: { snapshot: () => settings }, env: () => ({...env}) };
  const data = { version: 1, runs: [], schedules: [], receipts: [], files: [], releases: [], plugins: [],
    events: [], inbox: [], storage: { types: [] } };
  const { binding } = require("../gui/operation-deadlines").preview(ctx, data);
  return { ctx, data, binding, env };
}

test("The approved deadline connection and the one supplied at launch must be the same", async t => {
  const { ctx, data, binding, env } = serviceContext(t);
  const worker = path.join(ctx.root, "src/core/jobs/deadlines.js");
  fs.mkdirSync(path.dirname(worker), { recursive: true });
  // A synthetic worker only records invocation. No database is opened.
  fs.writeFileSync(worker, 'require("node:fs").writeFileSync("invoked", "yes");');
  const request = { control: "run-once", binding, revision: "source" };
  const { run } = require("../gui/operation-deadlines");
  await assert.rejects(run(ctx, data, request, {}, new AbortController().signal, () => {
    env.DATABASE_URL = path.join(ctx.root, "replacement.db");
    fs.writeFileSync(env.DATABASE_URL, "");
    return true;
  }), /connection changed/i);
  assert.equal(fs.existsSync(path.join(ctx.root, "invoked")), false);
});

test("Unresolved deadline outcomes survive the ordinary history limit until a queue refresh", async t => {
  const { ctx, data, binding } = serviceContext(t);
  data.runs = Array.from({ length: 80 }, (_, i) =>
    ({ kind: "schema", status: "Passed", started: 100 - i, id: randomUUID() }));
  const unresolved = { kind: "deadlines", binding, id: randomUUID(), status: "Outcome unknown", started: 1 };
  data.runs.push(unresolved);
  fs.writeFileSync(path.join(ctx.stateDir, "operations.json"), JSON.stringify(data));
  const host = require("../gui/operations")(ctx);
  try {
    const status = await host.handle({ action: "status", deadlines: true });
    assert.equal(status.deadlines.unknown, true);
    assert.equal(status.runs.some(run => run.id === unresolved.id), true);
    const worker = path.join(ctx.root, "src/core/jobs/deadlines.js");
    fs.mkdirSync(path.dirname(worker), { recursive: true });
    fs.writeFileSync(worker, 'if (process.argv[2] !== "status") process.exit(1); console.log("{}");');
    const reservation = await host.handle({ action: "reserveOperation", operation: "deadlines" });
    await host.handle({ id: reservation.id, action: "deadlines", control: "status",
      prepared: true, confirmed: true, version: 1, binding, revision: "source", review: status.deadlines.review });
    let result;
    for (let i = 0; i < 100; i++) {
      result = await host.handle({ action: "status", deadlines: true });
      if (!result.current) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(result.deadlines.unknown, false);
    assert.equal(result.runs.some(run => run.id === unresolved.id), false);
    assert.equal(result.runs[0].status, "Passed");
  } finally {
    await host.close();
  }
});

for (const runtime of ["go", "node"]) test(runtime + " schedule retirement checks the live queue again at save", async t => {
  const { ctx, data, binding, env } = serviceContext(t);
  const source = ctx.read();
  source.design.runtime = runtime;
  source.design.database = "sqlite";
  const db = new (require("node:sqlite").DatabaseSync)(env.DATABASE_URL);
  const go = runtime === "go";
  db.exec(go ? "CREATE TABLE kp_records(module TEXT)" :
    "CREATE TABLE kp_documents(collection TEXT,record TEXT,payload TEXT,PRIMARY KEY(collection,record));" +
    "INSERT INTO kp_documents VALUES ('_control','write','1');");
  const host = require("../gui/operations")(ctx);
  const review = () => host.handle({ action: "reviewDeadlineRemoval", revision: source.revision, module: "claim" });
  const saved = { ID: id, Kind: "deadlines", Status: "waiting", Tries: 3, Attempt: 0, Next: schedule.first };
  let applied = 0;
  try {
    await assert.rejects(host.handle({ action: "reviewDeadlineRemoval", revision: "old", module: "claim" }), /changed|reopen/i);
    await assert.rejects(host.handle({ action: "reviewDeadlineRemoval", revision: source.revision, module: "other" }), /schedule|module/i);
    const empty = await review();
    assert.deepEqual(empty.checks, [{ module: "claim", version: 1, state: "Inactive" }]);
    assert.equal(JSON.stringify(empty).includes(binding), false);
    const baseline = await host.deadlineRemoval(source.revision, ["claim"]);
    if (go) db.exec("CREATE TABLE kp_job_queue(tenant TEXT PRIMARY KEY,revision INTEGER,body TEXT)");
    const set = row => db.prepare(go ?
      "INSERT OR REPLACE INTO kp_job_queue VALUES ('workflow-checks',1,?)" :
      "INSERT OR REPLACE INTO kp_documents VALUES ('_deadline_checks','workflow-checks',?)")
      .run(JSON.stringify({ [row.ID]: row }));
    const commit = proof => host.deadlineRemoval(source.revision, ["claim"], proof, () => ++applied);
    set(saved);
    await assert.rejects(review(), /cancel.*jobs/i);
    await assert.rejects(commit(baseline), /cancel.*jobs/i);
    set({ ...saved, ID: id.replace("-v1", "-v2"), Status: "running", Until: "2099-01-01T00:00:00Z" });
    await assert.rejects(commit(baseline), /cancel.*jobs/i);
    const retired = "deadline-" + createHash("sha256").update("retired").digest("hex") + "-v1";
    set({ ...saved, ID: retired });
    await assert.rejects(review(), /cannot verify/i);
    set({ ...saved, ID: retired, Status: "cancelled" });
    assert.deepEqual(await review(), empty);
    set({ ...saved, Kind: "other" });
    await assert.rejects(review(), /cannot verify/i);
    set({ ...saved, Status: "cancelled" });
    await assert.rejects(commit(baseline), /changed/i);
    const cleared = await host.deadlineRemoval(source.revision, ["claim"]);
    assert.equal(cleared.summary.checks[0].state, "Cancelled");
    const originalURL = env.DATABASE_URL;
    env.DATABASE_URL = path.join(ctx.root, "different.db");
    fs.writeFileSync(env.DATABASE_URL, "");
    // Reject the changed binding before querying the new, unreviewed database.
    await assert.rejects(commit(cleared), /connection changed/i);
    env.DATABASE_URL = originalURL;
    source.revision = "newer";
    await assert.rejects(commit(cleared), /changed/i);
    source.revision = "source";
    const checking = commit(cleared);
    await host.handle({ action: "status" }, Symbol("new operator"));
    await assert.rejects(checking, /operator|session/i);
    assert.equal(applied, 0);
    await assert.rejects(commit(cleared), /operator|session/i);
    const fresh = await host.deadlineRemoval(source.revision, ["claim"]);
    assert.equal(await commit(fresh), 1);
    assert.equal(applied, 1);
    const original = db.prepare(go ?
      "SELECT body AS value FROM kp_job_queue" :
      "SELECT payload AS value FROM kp_documents WHERE collection='_deadline_checks'").get();
    assert.equal(JSON.parse(original.value)[id].Status, "cancelled");
    assert.equal(data.runs.length, 0);
  } finally {
    await host.close();
    db.close();
  }
});

test("One source receipt spans an asynchronous queue check, duplicate apply and a lost response", async () => {
  const { UserError } = require("../utils/project");
  let request = 0, approved, writes = 0, revision = "initial";
  const ledger = require("../gui/source-receipts")({
    async review() { return { id: String(++request), files: [{}] }; },
    read() { return { revision }; },
    apply() {
      return new Promise((resolve, reject) => {
        approved = ok => {
          if (!ok) return reject(Object.assign(new UserError("Cancel the active deadline first."), { beforeWrite: true }));
          writes++;
          revision = "next";
          resolve({ revision, backup: "one" });
        };
      });
    },
  });
  const draft = { design: { name: "claim" }, revision };
  const blocked = (await ledger.review(draft)).id;
  const first = ledger.apply(blocked);
  assert.equal(ledger.status(blocked).state, "running");
  assert.equal(ledger.apply(blocked).state, "running");
  approved(false);
  await assert.rejects(first, /active deadline/);
  assert.equal(ledger.status(blocked).state, "rejected");
  assert.deepEqual(ledger.status(blocked).draft, draft.design);
  assert.equal(writes, 0);
  const id = (await ledger.review(draft)).id;
  const reply = ledger.apply(id);
  assert.equal(ledger.cancel(id).state, "running");
  approved(true);
  await reply;
  assert.equal(ledger.status(id).state, "saved");
  assert.equal(ledger.apply(id).backup, "one");
  assert.equal(writes, 1);
});
