// An operator can count overdue work without issuing a decision, moving a
// record, publishing private details or borrowing an application's identity.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const fs = require("node:fs");
const path = require("node:path");
const { sample, generate, service } = require("./fixtures/workflow-service.cjs");
const { normalizeSpec, serializeSpec } = require("../utils/spec");

const schedule = Object.freeze({ version: 1, first: "2026-01-02T08:00:00Z", minutes: 0, attempts: 1 });
const configure = (mod) => {
  mod.behavior.schedule = { ...schedule };
  Object.assign(mod.behavior.workflowPolicy.guards[0], { withinMinutes: 30, escalation: "claims:escalate" });
};
const id = "deadline-" + createHash("sha256").update("claim").digest("hex") + "-v1";

test("A deadline declaration round trips in Go and Node SQL plans and the Node spec", async () => {
  const { plan, commands } = await import("../gui/web/design.mjs");
  for (const runtime of ["go", "node"]) {
    const design = await sample(runtime);
    const mod = design.modules[0];
    configure(mod);
    for (const driver of ["postgres", "sqlite"]) {
      design.database = design.nodeDatabase = driver;
      const add = commands(plan(design)).find(argv => argv.includes("--module-options"));
      assert.deepEqual(JSON.parse(add[add.indexOf("--module-options") + 1]).schedule, schedule);
      mod.behavior.schedule.first = "2026-01-02 08:00";
      assert.throws(() => plan(design), /UTC start/i);
      mod.behavior.schedule.first = schedule.first;
    }
    for (const driver of ["mongodb", "mysql"]) {
      design.database = design.nodeDatabase = driver;
      assert.throws(() => plan(design), /deadline/i);
    }
  }
  const raw = {
    name: "request", fields: { amount: { type: "integer" } }, statuses: ["draft", "ready"],
    workflowPolicy: { version: 1, guards: [{ from: "draft", to: "ready", withinMinutes: 30 }] },
    schedule,
  };
  assert.match(serializeSpec(normalizeSpec(raw)), /"schedule":/);
  for (const patch of [
    { first: "2026-02-30T08:00:00Z" }, { first: "2026-09-01" }, { first: "2026-01-05 09:00" },
    { first: "2026-01-05T09:00:00" }, { version: 0 }, { attempts: 17 },
    { minutes: -1 }, { skipAfter: 5 }, { zone: "Invalid/Nowhere" }, { zone: "UTC", minutes: 10 },
    { backoff: 3601 }, { extra: "unknown" },
  ]) assert.throws(() => normalizeSpec({ ...raw, schedule: { ...schedule, ...patch } }), /invalid workflow/i);
  assert.throws(() => normalizeSpec({ ...raw, workflowPolicy: undefined }), /deadline/i);
});

test("Node daily checks honor a working calendar, skip missing times and coalesce repeated times", () => {
  const { following } = require("../templates/core/jobs/deadlines");
  const spec = { Zone: "America/New_York", At: "2026-03-06T07:30:00Z" };
  assert.equal(following(spec, Date.parse("2026-03-07T08:00:00Z")), "2026-03-09T06:30:00.000Z");
  assert.equal(following({ ...spec, Weekdays: [1, 2, 3], Holidays: ["2026-03-09"] },
    Date.parse("2026-03-07T08:00:00Z")), "2026-03-10T06:30:00.000Z");
  const fold = { ...spec, At: "2026-10-27T05:30:00Z" };
  assert.equal(following(fold, Date.parse("2026-10-31T06:00:00Z")), "2026-11-01T05:30:00.000Z");
  assert.equal(following(fold, Date.parse("2026-11-01T05:31:00Z")), "2026-11-02T06:30:00.000Z");
});

test("Node leased checks reject a late owner, honor bounded retry and skip a missed recurrence", () => {
  const { apply } = require("../templates/core/jobs/deadline-queue");
  const tasks = new Map([[id, { ID: id, Kind: "deadlines", At: schedule.first, Tries: 2,
    Backoff: 15, Cron: "@every 30m", SkipAfter: 5 }]]);
  const queue = {};
  const start = Date.parse(schedule.first);
  const act = (action, seconds = 0, lease) => apply(queue, tasks, action, start + seconds * 1000, id, lease);
  act("activate");
  const first = act("claim");
  assert.equal(first.ID, id);
  assert.equal(act("claim", 5), undefined);
  assert.equal(act("claim", 61), undefined);
  assert.equal(queue[id].History.at(-1).Action, "timeout");
  assert.equal(act("claim", 75), undefined);
  const latest = act("claim", 76);
  assert.notEqual(first.Token, latest.Token);
  assert.throws(() => act("complete", 77, first));
  act("cancel", 78);
  assert.throws(() => act("complete", 79, latest));
  assert.throws(() => act("retry", 80));
  act("activate", 81);
  assert.equal(queue[id].Status, "cancelled");
  delete queue[id];
  act("activate");
  assert.equal(act("claim", 360), undefined);
  assert.equal(queue[id].History.at(-1).Action, "missed");
  assert.equal(Date.parse(queue[id].Next), start + 36 * 60000);
  assert.throws(() => apply(queue, new Map([[id, { ...tasks.get(id), Tries: 3 }]]), "activate", start));
});

const live = process.env.KP_OPERATIONS_LIVE === "1";
const driver = process.env.KP_LIFECYCLE_DB || "sqlite";
assert.ok(["sqlite", "postgres"].includes(driver));
async function fixture(t) {
  if (driver === "sqlite") return;
  const db = await require("./fixtures/private-postgres.cjs")(t);
  t.diagnostic(db.version);
  await db.sql("CREATE DATABASE kp_workflow");
  return db;
}
test("Escalation publishes only a business permission, never IAM, purpose or workflow attestations", async () => {
  const { consumerReviewGrants } = await import("../gui/web/domain.mjs");
  const grants = value => consumerReviewGrants({ guards: [{ withinMinutes: 5, escalation: value }] });
  assert.deepEqual(grants("claims:escalate"), ["claims:escalate"]);
  for (const value of ["role:update", "USER:delegate", "purpose:read", "console:admin", "admin:delete",
    "workflow:assign", "workflow:human", "workflow:migrate", "workflow:next", "auth:login", "session:export",
    "claim:*", "*", "constructor:a", "toString:a", "claim:review:all"])
    assert.deepEqual(grants(value), [], value);
});
test("node deadline support needs upgraded helpers and keeps authored files during preview and apply",
  { skip: !live }, async t => {
    const { root, run, workspace } = await generate(t, "node", configure);
    const worker = path.join(root, "src/core/jobs/deadlines.js");
    const hook = path.join(root, "src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(hook, "\n// authored access policy kept\n");
    const original = fs.readFileSync(hook);
    fs.unlinkSync(worker);
    assert.throws(() => run("generate"), e => /upgrade.*deadline/i.test(String(e.stderr)));
    run("upgrade", "--dry-run");
    assert.equal(fs.existsSync(worker), false);
    run("upgrade", "--allow-dirty"); // This disposable fixture has no Git history.
    assert.equal(fs.existsSync(worker), true);
    run("generate");
    assert.deepEqual(fs.readFileSync(hook), original);
    assert.deepEqual(workspace.read().design.modules.find(m => m.name === "claim").behavior.schedule, schedule);
  });

for (const runtime of ["node", "go"]) {
  const go = runtime === "go";
  const skip = !live || (go && !process.env.KIMEPOP_GUI_TEST_GO);
  test(runtime + " source review cannot retire a schedule activated before save", { skip }, async t => {
    const postgres = await fixture(t);
    const { root, env, run, workspace } = await generate(t, runtime, configure, postgres);
    if (!postgres) env.DATABASE_URL = path.join(root, "workflow.db");
    run("migrate", "create", "initial");
    run("migrate", "apply");
    const old = process.env;
    process.env = { ...env, KIMEPOP_GUI_HOME: path.join(path.dirname(root), "private") };
    t.after(async () => {
      try { await workspace.console.close(); }
      finally { process.env = old; }
    });
    const database = body => workspace.console.handle("database", body);
    const prior = await database({ action: "read" });
    await database({ action: "connect", name: "Private fixture", confirmed: true,
      uri: postgres ? env.DATABASE_URL : "workflow.db", revision: prior.revision, changeId: randomUUID() });
    const original = workspace.read();
    const draft = structuredClone(original.design);
    const module = draft.modules.find(m => m.name === "claim");
    delete module.behavior.schedule;
    const receipts = require("../gui/source-receipts")(workspace);
    const request = { revision: original.revision, design: draft };
    const review = await receipts.review(request);
    assert.deepEqual(review.deadlineRemoval?.checks, [{ module: "claim", version: 1, state: "Inactive" }]);
    assert.equal(review.deadlineRemoval.connection, "Private fixture");
    assert.equal(JSON.stringify(review.deadlineRemoval).includes(env.DATABASE_URL), false);
    const db = !postgres && require("better-sqlite3")(env.DATABASE_URL);
    if (db) t.after(() => db.close());
    const sql = (text, values = []) => postgres
      ? postgres.sql(text, values, "kp_workflow")
      : db.prepare(text).run(...values);
    if (go) await sql("CREATE TABLE IF NOT EXISTS kp_job_queue(tenant TEXT PRIMARY KEY, revision BIGINT, body TEXT)");
    const entry = { ID: id, Kind: "deadlines", Status: "waiting", Next: schedule.first, Tries: 1, Attempt: 0 };
    const save = async status => {
      const statement = go
        ? "INSERT INTO kp_job_queue(tenant,revision,body) VALUES ('workflow-checks',1,?) ON CONFLICT(tenant) DO UPDATE SET body=excluded.body"
        : "INSERT INTO kp_documents(collection,record,payload) VALUES ('_deadline_checks','workflow-checks',?) ON CONFLICT(collection,record) DO UPDATE SET payload=excluded.payload";
      await sql(postgres ? statement.replace("?", "$1") : statement, [JSON.stringify({ [id]: { ...entry, Status: status } })]);
    };
    await save("waiting");
    const first = receipts.apply(review.id);
    assert.equal(receipts.apply(review.id).state, "running");
    await assert.rejects(first, /cancel.*jobs/i);
    assert.equal(receipts.status(review.id).state, "rejected");
    assert.equal(workspace.read().revision, original.revision);
    await assert.rejects(receipts.review(request), /cancel.*jobs/i);
    await save("cancelled");
    const next = await receipts.review(request);
    assert.equal(next.deadlineRemoval.checks[0].state, "Cancelled");
    const saved = await receipts.apply(next.id);
    assert.equal(saved.state, "saved");
    assert.equal(receipts.status(next.id).state, "saved");
    assert.equal((await receipts.apply(next.id)).backup, saved.backup);
    const reopened = workspace.read().design.modules.find(m => m.name === "claim").behavior;
    assert.equal(reopened.schedule, undefined);
    assert.equal(reopened.workflowPolicy.guards[0].withinMinutes, 30);
  });
  test(runtime + " explicit escalation is available to standalone and embedded IAM without granting any route", { skip },
    async t => {
      const { root, workspace, run } = await generate(t, runtime, configure);
      const transfer = workspace.issuer(workspace.read().revision);
      assert.equal(transfer.permissions.has("claims:escalate"), true);
      assert.equal(transfer.permissions.has("workflow:assign"), false);
      run("add-iam");
      run("generate");
      const project = workspace.read({ recordAccess: true }).design;
      const directory = require("../gui/admin").catalogue(fs.realpathSync(root), project, "/api/v1");
      assert.equal(directory.iam, true);
      assert.equal(directory.grants.includes("claims:escalate"), true);
      assert.equal(directory.routes.some(r => r.permission === "claims:escalate"), false);
      const roles = path.join(root, go ? "internal" : "src", "modules", "roles");
      const seed = JSON.parse(fs.readFileSync(path.join(roles, "seed/roles.json")));
      assert.equal(seed.some(r => r.permissions.includes("claims:escalate")), false);
      assert.equal(seed.some(r => r.name === "administrator" && r.permissions.includes("*")), true);
    });
  test(runtime + " generated deadline checks serialize a count-only scan, retry a failure and never decide", { skip },
    async t => {
      const postgres = await fixture(t);
      const { root, env, request, workspace } = await service(t, runtime, configure, postgres);
      const result = await request("maker", "POST", "", {
        quantity: 1, cost: "10.01", evidence: "private-evidence", signedRef: "private-reference",
      });
      assert.equal(result.code, 201);
      const only = ["claims:escalate"];
      assert.equal((await request("no-route", "GET", "/" + result.data.claimId, undefined, only)).code, 403);
      assert.equal((await request("no-route", "PATCH", "/" + result.data.claimId + "/status",
        { status: "submitted", version: result.data.version }, only)).code, 403);
      assert.deepEqual(workspace.read().design.modules.find(m => m.name === "claim").behavior.schedule, schedule);
      const bin = go ? path.join(path.dirname(root), "deadlines") : process.execPath;
      const args = go ? [] : ["src/core/jobs/deadlines.js"];
      if (go) await exec("go", ["build", "-o", bin, "./cmd/deadlines"], { cwd: root, env });
      const call = async (cmd, changes, job) => {
        const { stdout } = await exec(bin, [...args, cmd, ...(job ? [job] : [])],
          { cwd: root, env: { ...env, ...changes }, timeout: 15000 });
        return stdout.trim() ? JSON.parse(stdout) : null;
      };
      const denied = async (cmd, changes, job) => assert.rejects(call(cmd, changes, job), error => {
        assert.equal(error.stdout, "");
        assert.match(error.stderr, /^Deadline check failed\./);
        assert.doesNotMatch(error.stderr, /private-|metadata|DATABASE_URL/i);
        return true;
      });
      const status = async () => {
        const report = await call("status");
        assert.deepEqual(Object.keys(report), [id]);
        assert.equal(report[id].Token || "", "");
        assert.doesNotMatch(JSON.stringify(report), /private-|metadata|maker|fingerprint/i);
        return report[id];
      };
      for (const scope of [{ TENANT_ID: "other" }, { SERVICE_PURPOSE: "ops" }, { DB_DRIVER: "mysql" }])
        await denied("activate", scope);
      await call("activate");
      await call("activate");
      const initial = await status();
      assert.equal(initial.Status, "waiting");
      assert.equal(initial.History.length, 1);
      await denied("retry", {}, id);
      await denied("cancel", {}, id + "0");
      const db = !postgres && require("better-sqlite3")(env.DATABASE_URL);
      if (db) t.after(() => db.close());
      const sql = async (text, values = []) => {
        if (postgres) return postgres.sql(text, values, "kp_workflow");
        const statement = db.prepare(text);
        return statement.reader ? statement.all(...values) : statement.run(...values);
      };
      const table = go ? "kp_records" : "kp_documents";
      const payload = go ? "data" : "payload";
      const column = go ? "module" : "collection";
      const identifier = go ? "id" : "record";
      // Hide only the data collection from this synthetic fixture. The Node
      // write guard and its queue share kp_documents, so fail its JSON read
      // with a malformed fixture row in the requested module instead.
      const readStored = () => sql("SELECT " + identifier + " AS key_id, CAST(" + payload +
        " AS TEXT) AS value FROM " + table + " WHERE " + column + "='claim' ORDER BY " + identifier);
      const initialRows = await readStored();
      assert.equal(initialRows.length, 1);
      const update = (text, key = initialRows[0].key_id) => sql("UPDATE " + table + " SET " + payload + "=" +
        (postgres ? "$1" : "?") + " WHERE " + column + "='claim' AND " + identifier + "=" +
        (postgres ? "$2" : "?"), [text, key]);
      if (go) await sql("ALTER TABLE kp_records RENAME TO temporarily_unavailable");
      else await update("{");
      await denied("run-once");
      if (go) await sql("ALTER TABLE temporarily_unavailable RENAME TO kp_records");
      else await update(initialRows[0].value);
      assert.equal((await status()).Status, "failed");
      await call("retry", {}, id);
      // Add a retired policy and an archived record. Both have the same old
      // timestamp, but only the current, unarchived record is overdue.
      for (const quantity of [2, 3]) {
        const extra = await request("maker", "POST", "", {
          quantity, cost: "10.01", evidence: "private-evidence", signedRef: "private-reference",
        });
        assert.equal(extra.code, 201);
      }
      const rows = await readStored();
      assert.equal(rows.length, 3);
      for (const row of rows) {
        const stored = JSON.parse(row.value);
        stored.metadata.workflow.enteredAt = "2025-01-02T08:00:00.000Z";
        if (Number(stored.quantity) === 2) stored.metadata.workflow.fingerprint = "0".repeat(64);
        if (Number(stored.quantity) === 3) stored.isArchived = true;
        await update(JSON.stringify(stored), row.key_id);
      }
      const digest = async () => createHash("sha256").update(JSON.stringify(await readStored())).digest("hex");
      const before = await digest();
      const scans = (await Promise.all([call("run-once"), call("run-once")])).filter(Boolean);
      assert.equal(scans.length, 1);
      assert.deepEqual(Object.keys(scans[0]).sort(), ["checkedAt", "module", "needsReview", "overdue"]);
      assert.equal(scans[0].overdue, 1);
      assert.equal(scans[0].needsReview, 1);
      assert.equal(scans[0].module, "claim");
      assert.equal((await status()).Status, "done");
      assert.equal(await call("run-once"), null);
      await denied("cancel", {}, id);
      assert.equal(await digest(), before, "worker may not change workflow data");
      const read = await request("operator", "GET", "/" + result.data.claimId);
      assert.equal(read.code, 200);
      assert.equal(read.data.status, "draft");
    });
}
