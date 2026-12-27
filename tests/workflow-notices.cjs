// Isolated operator dispatch. The generated services and workers only call
// a disposable HTTPS gateway and a database owned by this test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { execFile, execFileSync } = require("node:child_process");
const exec = require("node:util").promisify(execFile);
const fs = require("node:fs");
const path = require("node:path");
const { sample, generate, service } = require("./fixtures/workflow-service.cjs");
const { privateDatabase, requested } = require("./fixtures/workflow-audit.cjs");
const { gateway, notifyClaim } = require("./fixtures/deadline-gateway.cjs");

const id = "deadline-" + createHash("sha256").update("claim").digest("hex") + "-v1";
const live = process.env.KP_OPERATIONS_LIVE === "1";
test("Private deadline profiles bind each manual and automatic check to the reviewed gateway", async t => {
  const { randomBytes } = require("node:crypto");
  const controls = require("../gui/operation-deadlines");
  const design = await sample("node");
  const mod = design.modules[0];
  notifyClaim(mod);
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-deadline-settings-"));
  const root = path.join(dir, "service");
  const profiles = path.join(dir, "gateways");
  const previous = process.env.KIMEPOP_GUI_DEADLINE_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.KIMEPOP_GUI_DEADLINE_DIR;
    else process.env.KIMEPOP_GUI_DEADLINE_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(root);
  fs.mkdirSync(profiles, { mode: 0o700 });
  const filename = path.join(root, "checked.db");
  fs.writeFileSync(filename, "");
  process.env.KIMEPOP_GUI_DEADLINE_DIR = profiles;
  let revision = "initial";
  const ctx = {
    root, read: () => ({ design, revision, ready: true }),
    settings: { snapshot: () => ({ active: "local", profiles: [{ id: "local", name: "Demo", driver: "sqlite" }] }) },
    env: () => ({ DATABASE_URL: filename, DB_DRIVER: "sqlite" }),
  };
  const data = { version: 1, runs: [] };
  const read = () => controls.preview(ctx, data);
  const blank = read();
  assert.equal(blank.notice?.configured, false);
  const service = createHash("sha256").update(fs.realpathSync(root)).digest("hex");
  assert.equal(blank.notice.template.service, service);
  const config = path.join(profiles, service + ".json");
  const key = randomBytes(48).toString("hex");
  const worker = { KIMEPOP_DEADLINE_URL: "https://notice.invalid/private-channel", KIMEPOP_DEADLINE_KEY: key };
  const approve = (environment = worker, change) =>
    fs.writeFileSync(config, JSON.stringify({ ...blank.notice.template, environment, ...change }), { mode: 0o600 });
  const make = (plan, control) => ({
    version: data.version, revision, prepared: true, confirmed: true, control, review: plan.review, binding: plan.binding,
  });
  assert.throws(() => controls.preflight(ctx, data, make(blank, "activate")), /gateway/);
  controls.preflight(ctx, data, make(blank, "status"));
  for (const bad of [
    { KIMEPOP_DEADLINE_URL: "http://notice.invalid/receiver" },
    { KIMEPOP_DEADLINE_URL: "https://notice.invalid/channel?template=private" },
    { KIMEPOP_DELIVERY_KEY: randomBytes(48).toString("hex") },
    { KIMEPOP_DEADLINE_CA: filename }, { KIMEPOP_DEADLINE_KEY: "short" },
    { SERVICE_PURPOSE: "not-allowed" }, { NODE_OPTIONS: "not-allowed" },
  ]) {
    approve({ ...worker, ...bad });
    assert.equal(read().notice.configured, false);
  }
  for (const mismatch of ["service", "database", "runtime", "binding", "revision", "name", "extra"]) {
    approve(worker, { [mismatch]: "other" });
    assert.equal(read().notice.configured, false);
  }
  approve();
  if (process.platform !== "win32") {
    fs.chmodSync(config, 0o644);
    assert.equal(read().notice.configured, false);
    fs.chmodSync(config, 0o600);
    fs.chmodSync(profiles, 0o755);
    assert.equal(read().notice.configured, false);
    fs.chmodSync(profiles, 0o700);
  }
  const mirror = path.join(root, service + ".json");
  fs.linkSync(config, mirror);
  assert.equal(read().notice.configured, false);
  fs.rmSync(mirror);
  const enabled = read();
  assert.equal(enabled.notice.configured, true);
  assert.equal(enabled.notice.host, "notice.invalid");
  for (const privateValue of [key, profiles, "/private-channel"])
    assert.equal(JSON.stringify(enabled).includes(privateValue), false);
  controls.preflight(ctx, data, make(enabled, "activate"));
  data.deadlineStatus = { at: 1, binding: enabled.binding,
    queue: [{ id, status: "waiting", next: "2024-01-01T00:00:00Z" }] };
  const plan = read();
  const command = make(plan, "run-once");
  const watcher = controls.automation(ctx, data);
  const consent = { ...command, enabled: true };
  watcher.check(consent);
  watcher.update(consent, {});
  const pending = watcher.next();
  assert.ok(watcher.authorized(pending));
  approve({ ...worker, KIMEPOP_DEADLINE_KEY: randomBytes(48).toString("hex") });
  assert.throws(() => controls.preflight(ctx, data, command), /Confirm/);
  assert.equal(watcher.authorized(pending), false);
  assert.equal(watcher.active(), false);
  assert.match(watcher.status().reason, /gateway/i);
  revision = "replacement";
  assert.equal(read().notice.configured, false);
  const runtime = require("../gui/operation-runtime").runtimeEnvironment({
    ...worker, KIMEPOP_GUI_DEADLINE_DIR: profiles, KIMEPOP_DELIVERY_KEY: "private", KIMEPOP_DEADLINE_CA: filename,
    AUTH_MODE: "jwt",
  });
  assert.deepEqual(Object.keys(runtime), ["AUTH_MODE"]);
});

test("Deadline notices persist only approved teams, generic text and optional escalation", async () => {
  const { commands, plan } = await import("../gui/web/design.mjs");
  const { normalizeSpec } = require("../utils/spec");
  for (const runtime of ["node", "go"]) {
    const design = await sample(runtime);
    const mod = design.modules[0];
    notifyClaim(mod);
    const n = mod.behavior.schedule.notification;
    for (const driver of ["sqlite", "postgres"]) {
      design.nodeDatabase = design.database = driver;
      const command = commands(plan(design)).find(c => c.includes("--module-options"));
      assert.deepEqual(JSON.parse(command[command.indexOf("--module-options") + 1]).schedule.notification, n);
    }
    for (const patch of [
      { team: "" }, { team: "Not a channel" }, { team: "x".repeat(41) }, { template: "custom" },
      { after: 0 }, { after: 10081 }, { after: 1.5 }, { after: undefined }, { escalation: "intake" },
      { escalation: "" }, { escalation: undefined }, { payload: {} }, { url: "unapproved" },
    ]) {
      const invalid = { ...n, ...patch };
      mod.behavior.schedule.notification = invalid;
      assert.throws(() => plan(design), /team|escalat|notification/i);
      assert.throws(() => normalizeSpec({
        name: "claim", statuses: ["draft", "submitted"], fields: { note: { type: "string" } },
        workflowPolicy: { version: 1, guards: [{ from: "draft", to: "submitted", withinMinutes: 15 }] },
        schedule: mod.behavior.schedule,
      }), /team|escalat|notification/i);
    }
    mod.behavior.schedule.notification = { team: "reviewers", template: "overdue" };
    plan(design);
    const target = { team: "reviewers", template: "overdue", from: "draft", to: "submitted" };
    mod.behavior.schedule.notification = target;
    plan(design);
    for (const patch of [{ from: undefined }, { to: undefined }, { from: "", to: "" },
      { from: null, to: null }, { to: "returned" }, { from: "submitted", to: "approved" }]) {
      mod.behavior.schedule.notification = { ...target, ...patch };
      assert.throws(() => plan(design), /transition/i);
    }
  }
});

test("A prior Node deadline scanner cannot claim delivery capability", { skip: !live }, async t => {
  const { root, workspace, run } = await generate(t, "node", notifyClaim);
  const file = "src/core/jobs/deadlines.js";
  const worker = path.join(root, file);
  const current = fs.readFileSync(worker, "utf8");
  const old = current.replaceAll("dispatchDeadline", "oldUnavailable");
  assert.ok(current !== old);
  fs.writeFileSync(worker, old);
  const oldPlan = workspace.read({ deadlineAccess: true });
  assert.equal(oldPlan.ready, false);
  assert.throws(() => run("generate"), e => /upgrade.*deadline/i.test(String(e.stderr)));
  const review = await workspace.review(oldPlan.revision, workspace.read().design, "upgrade");
  assert.ok(review.files.some(f => f.path === file));
  workspace.apply(review.id);
  assert.ok(fs.readFileSync(worker, "utf8") === current);
  assert.equal(workspace.read({ deadlineAccess: true }).ready, true);
});

test("go " + (requested ? "PostgreSQL" : "SQLite") + " adopts inactive prior worker tables only through a reviewed migration", {
  skip: !live || !process.env.KIMEPOP_GUI_TEST_GO || !!requested && requested !== "postgres",
}, async t => {
  const postgres = await privateDatabase(t, requested, "go");
  const { root, env, run, workspace } = await generate(t, "go", mod => {
    notifyClaim(mod);
    delete mod.behavior.schedule;
  }, postgres);
  run("migrate", "create", "baseline");
  run("migrate", "apply");
  const dir = path.dirname(root);
  const db = postgres ? null : require("better-sqlite3")(env.DATABASE_URL);
  if (db) t.after(() => db.close());
  const sql = async (text, values = []) => {
    if (postgres) return postgres.sql(text, values, "kp_workflow");
    const st = db.prepare(text);
    return st.reader ? st.all(...values) : st.run(...values);
  };
  const worker = path.join(dir, "upgrade-check");
  const runWorker = (...args) => execFileSync(worker, args, { env, cwd: root, stdio: "pipe", timeout: 25000 }).toString();
  const hooks = path.join(root,"internal/modules/claim/hooks.go");
  fs.appendFileSync(hooks,"\n// Authored review fixture.\n");
  const original = fs.readFileSync(hooks);
  const file = path.join(root, "internal/modules/claim/claim.spec.json");
  const spec = JSON.parse(fs.readFileSync(file));
  const design = await sample("go");
  notifyClaim(design.modules[0]);
  spec.schedule = design.modules[0].behavior.schedule;
  const generateSpec = () => {
    fs.writeFileSync(file, JSON.stringify(spec, null, 2) + "\n");
    run("generate");
    assert.ok(fs.readFileSync(hooks).equals(original));
  };
  generateSpec();
  assert.equal(workspace.read({deadlineAccess: true}).ready, true);
  await exec("go", ["build", "-o", worker, "./cmd/deadlines"], { cwd: root, env });
  assert.deepEqual(JSON.parse(runWorker("status")), {});
  assert.throws(() => runWorker("activate"), /Deadline check failed/, "Managed workers require an applied revision before activation.");
  const tables = await sql(postgres ? "SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND tablename IN ('kp_job_queue','kp_deadline_receipts')"
    : "SELECT name FROM sqlite_master WHERE name IN ('kp_job_queue','kp_deadline_receipts')");
  assert.equal(tables.length, 0);
  const preview = JSON.parse(run("migrate","diff","--json"));
  assert.deepEqual(preview.operations.map(item => item.table).sort(), ["kp_deadline_receipts","kp_job_queue"]);
  // Prior stock workers created these exact tables after recording the
  // original migration fingerprint. Reproduce that old order, not a custom
  // queue schema or a rewritten version of the migration history.
  await sql("CREATE TABLE IF NOT EXISTS kp_job_queue (tenant TEXT PRIMARY KEY, revision BIGINT NOT NULL, body TEXT NOT NULL)");
  await sql("CREATE TABLE IF NOT EXISTS kp_deadline_receipts (\n id TEXT PRIMARY KEY, state TEXT NOT NULL, attempts INTEGER NOT NULL, receipt TEXT NOT NULL)");
  const prior = JSON.stringify({ [id]: { ID:id, Kind:"deadlines", Status:"cancelled", Tries:1, At:spec.schedule.first, Next:spec.schedule.first } });
  await sql("INSERT INTO kp_job_queue VALUES('workflow-checks',3," + (postgres ? "$1" : "?") + ")", [prior]);
  await sql("INSERT INTO kp_deadline_receipts VALUES('" + "1".repeat(64) + "','confirmed',2,'Notice-1')");
  run("migrate","check");
  run("migrate","create","worker");
  assert.throws(() => run("migrate","verify"));
  await sql("CREATE TABLE kp_unrelated (id text)");
  assert.throws(() => run("migrate","check"));
  assert.throws(() => run("migrate","apply"));
  await sql("DROP TABLE kp_unrelated");
  run("migrate","check");
  run("migrate","apply");
  run("migrate","verify");
  assert.equal(JSON.parse(runWorker("status"))[id].Status, "cancelled");
  assert.throws(() => run("migrate","rollback-check"));
  assert.match(String(run("migrate","rollback-plan")), /reviewed restore/);
  delete spec.schedule;
  generateSpec();
  assert.equal(String(run("migrate","diff")), "");
  run("migrate","verify");
  assert.equal((await sql("SELECT body FROM kp_job_queue WHERE revision=3"))[0].body, prior);
  assert.equal((await sql("SELECT state FROM kp_deadline_receipts WHERE attempts=2"))[0].state, "confirmed");
  const project = workspace.read();
  assert.equal((await workspace.review(project.revision, project.design)).files.length, 0);
});

for (const runtime of ["node", "go"]) {
  const go = runtime === "go";
  const profile = requested === "postgres" ? "PostgreSQL" : "SQLite";
  const skip = !live || go && !process.env.KIMEPOP_GUI_TEST_GO || !!requested && requested !== "postgres";
  test(runtime + " " + profile + " sends a generic reminder and escalation once after a lost acknowledgement", { skip }, async t => {
    let owner, sqlite;
    t.after(async () => { await owner?.stop(); sqlite?.close(); });
    const postgres = await privateDatabase(t, requested, runtime);
    const { request, server, design, root, env, workspace } = await service(t, runtime, m => {
      notifyClaim(m);
      m.behavior.transitions.draft.push("returned");
      m.behavior.workflowPolicy.guards.unshift({ from: "draft", to: "returned", withinMinutes: 5 });
      Object.assign(m.behavior.schedule.notification,{ from: "draft", to:"submitted" });
    }, postgres);
    owner = server;
    const project = workspace.read({ deadlineAccess: true });
    assert.equal(project.ready, true);
    assert.deepEqual(workspace.read().design.modules.find(m => m.name === "claim").behavior.schedule.notification,
      { team: "intake", template: "follow-up", escalation: "review", after: 60, from: "draft", to: "submitted" });
    const folder = path.dirname(root);
    const receiver = await gateway(t, folder);
    const args = go ? [] : ["src/core/jobs/deadlines.js"];
    const bin = go ? path.join(folder, "deadline-check") : process.execPath;
    if (go) await exec("go", ["build", "-o", bin, "./cmd/deadlines"], { cwd: root, env });
    const command = async (action, settings = receiver.worker, job) => {
      const { stdout } = await exec(bin, [...args, action, ...(job ? [job] : [])], {
        cwd: root, env: { ...env, ...settings }, timeout: 25000,
      });
      return stdout.trim() ? JSON.parse(stdout) : null;
    };
    const status = async () => (await command("status", {}))[id]?.Status;
    const confirm = (data, delivery = receiver.delivery) => execFileSync(bin, [...args, "confirm"], {
      cwd: root, env: { ...env, ...delivery }, stdio: "pipe", timeout: 15000, input: JSON.stringify(data),
    });
    const denied = err => {
      assert.match(String(err.stderr), /^Deadline check failed\./);
      assert.equal(String(err.stdout), "");
      assert.doesNotMatch(String(err.stderr), /private-|127\.0|key|receipt|https|DATABASE_URL|claimId/i);
      return true;
    };
    if (!postgres) sqlite = require("better-sqlite3")(env.DATABASE_URL);
    const sql = async (text, values = []) => {
      if (postgres) return postgres.sql(text, values, "kp_workflow");
      const st = sqlite.prepare(text);
      return st.reader ? st.all(...values) : st.run(...values);
    };
    const table = go ? "kp_records" : "kp_documents", data = go ? "data" : "payload";
    const column = go ? "module" : "collection", key = go ? "id" : "record";
    const read = () => sql("SELECT " + key + " AS key_id, CAST(" + data + " AS TEXT) AS value FROM " +
      table + " WHERE " + column + "='claim' ORDER BY " + key);
    for (const quantity of [1, 2, 3, 4, 5]) {
      const created = await request("maker", "POST", "", {
        quantity, cost: "10.01", evidence: "private-example", signedRef: "private-reference",
      });
      assert.equal(created.code, 201);
    }
    const records = await read();
    assert.equal(records.length, 5);
    for (const record of records) {
      const value = JSON.parse(record.value);
      if (value.quantity === 5) continue;
      value.metadata.workflow.enteredAt = "2024-01-02T00:00:00Z";
      // Only the other edge has expired for this row. Include it in
      // module-wide counts, never in this team's notices.
      if (value.quantity === 4) value.metadata.workflow.enteredAt = new Date(Date.now() - 600000).toISOString();
      if (value.quantity === 2) value.metadata.workflow.fingerprint = "0".repeat(64);
      if (value.quantity === 3) value.isArchived = true;
      await sql("UPDATE " + table + " SET " + data + "=" + (postgres ? "$1" : "?") + " WHERE " + column +
        "='claim' AND " + key + "=" + (postgres ? "$2" : "?"), [JSON.stringify(value), record.key_id]);
    }
    const fingerprint = async () => createHash("sha256").update(JSON.stringify(await read())).digest("hex");
    const before = await fingerprint();
    const ledger = async () => {
      const rows = go ? await sql("SELECT state,attempts,receipt FROM kp_deadline_receipts") :
        (await sql("SELECT payload FROM kp_documents WHERE collection='_deadline_receipts'")).map(r => JSON.parse(r.payload));
      assert.ok(rows.every(row => Object.keys(row).sort().join() === "attempts,receipt,state"));
      return rows.sort((a, b) => a.receipt.localeCompare(b.receipt));
    };
    if (go) {
      assert.deepEqual(await sql("SELECT tenant FROM kp_job_queue"), [], "The baseline owns worker storage.");
      assert.deepEqual(await ledger(), []);
    }
    assert.equal(await status(), undefined);
    await command("activate", {});
    assert.equal(await status(), "waiting");
    assert.deepEqual(await ledger(), []);
    const jobs = go ? "kp_job_queue" : "kp_documents", body = go ? "body" : "payload";
    const filter = go ? "tenant='workflow-checks'" : "collection='_deadline_checks' AND record='workflow-checks'";
    const loaded = (await sql("SELECT " + body + " AS current_state FROM " + jobs + " WHERE " + filter))[0].current_state;
    const stale = JSON.parse(loaded);
    assert.match(stale[id].Notification, /^[a-f0-9]{64}$/);
    stale[id].Notification = "0".repeat(64);
    const update = async value => sql("UPDATE " + jobs + " SET " + body + "=" + (postgres ? "$1" : "?") +
      " WHERE " + filter, [value]);
    await update(JSON.stringify(stale));
    await assert.rejects(command("activate", {}), denied);
    await assert.rejects(command("run-once"), denied);
    assert.deepEqual(await ledger(), []);
    assert.equal(receiver.messages.length, 0);
    await update(loaded);
    await assert.rejects(command("status", { KIMEPOP_TENANT_MODE: "isolated" }), denied);
    await assert.rejects(command("run-once", { ...receiver.worker, SERVICE_PURPOSE: "unrelated" }), denied);
    assert.equal(receiver.messages.length, 0);
    receiver.loseResponse();
    await assert.rejects(command("run-once"), denied);
    assert.equal(await status(), "failed");
    assert.equal(receiver.messages.length, 1);
    assert.equal((await ledger())[0].state, "dispatched");
    await server.stop();
    await server.start(design, "restart", new AbortController().signal, []);
    await command("retry", {}, id);
    const scans = (await Promise.all([command("run-once"), command("run-once")])).filter(Boolean);
    assert.equal(scans.length, 1);
    assert.equal(scans[0].overdue, 2);
    assert.equal(scans[0].needsReview, 1);
    assert.equal(await status(), "done");
    assert.equal(receiver.failures(), 0);
    assert.equal(receiver.accepted.size, 2);
    assert.deepEqual(receiver.messages.map(m => m.recipient), ["intake", "intake", "review"]);
    const [lost, replay, escalation] = receiver.messages;
    assert.ok(lost.id === replay.id && escalation.id !== lost.id);
    assert.equal(replay.text, "Follow-up needed. Check the overdue queue.");
    assert.equal(escalation.text, "Escalation. " + replay.text);
    assert.ok(!/private-|maker|evidence|claimId/.test(JSON.stringify(receiver.messages)));
    assert.ok(records.every(r => !JSON.stringify(receiver.messages).includes(r.key_id)));
    assert.deepEqual(await ledger(), [
      { state: "accepted", attempts: 2, receipt: "Notice-0" }, { state: "accepted", attempts: 1, receipt: "Notice-1" },
    ]);
    const proof = receiver.proof(replay.id);
    assert.throws(() => confirm({ ...proof, id: escalation.id }), denied);
    assert.throws(() => confirm(proof, {}), denied);
    assert.throws(() => confirm(proof, { ...receiver.delivery, KIMEPOP_DEADLINE_KEY: receiver.delivery.KIMEPOP_DELIVERY_KEY }), denied);
    assert.throws(() => confirm({}), denied);
    confirm(proof);
    confirm(proof);
    assert.deepEqual((await ledger()).map(r => r.state), ["confirmed", "accepted"]);
    assert.equal(await command("run-once"), null);
    assert.equal(receiver.messages.length, 3);
    assert.equal(await fingerprint(), before, "An operator notice cannot move or edit any record.");
  });
}
