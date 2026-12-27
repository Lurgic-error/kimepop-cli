// The worker returns counts. Notices and expiry require distinct private
// profiles. Only opt-in expiry can call the service status endpoint.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const { tool, toolEnvironment } = require("./operation-runtime");
const backups = require("./operation-backups");
const profiles = require("./deadline-profile");
const node = require("../templates/core/jobs/deadlines");
const { validateDeadlineSchedule } = require("./web/domain.mjs");
const fail = message => { throw new UserError(message); };
const digest = value => createHash("sha256").update(value).digest("hex");
const jobID = (name, version) => "deadline-" + digest(name) + "-v" + version;
const jobs = {
  status: "Check deadline status",
  activate: "Activate deadline checks",
  "run-once": "Run due check",
  retry: "Retry deadline check",
  cancel: "Cancel deadline check",
};

function unresolved(run, data) {
  return run.kind === "deadlines" && run.status === "Outcome unknown" && !run.queueCheckedAt &&
    (run.binding !== data.deadlineStatus?.binding || run.started >= (data.deadlineStatus?.at || 0));
}

function preview(ctx, data) {
  try {
    const { design, revision } = ctx.read();
    const modules = design.modules.filter(m => m.behavior?.schedule);
    if (!modules.length) return;
    const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
    const env = ctx.env();
    const config = ctx.settings.snapshot();
    if (ctx.deployment || design.enterprise || config.binding || env.TENANT_ID || env.SERVICE_PURPOSE ||
        env.KIMEPOP_TENANT_MODE || !["postgres", "sqlite"].includes(driver))
      return { blocked: "Deadline checks need a dedicated SQLite or PostgreSQL service without tenant or purpose bindings." };
    if (!config.active || !config.profiles.some(p => p.id === config.active && p.driver === driver) ||
        driver !== env.DB_DRIVER)
      return { blocked: "Choose an active saved connection for this service before managing deadlines." };
    const target = backups.target(ctx);
    // The path can be reused by a different service. Bind consent to the
    // directory itself as well as to source bytes and the named database.
    const folder = fs.lstatSync(ctx.root, { bigint: true });
    if (!folder.isDirectory()) fail("Reopen the original service folder.");
    target.binding = digest(JSON.stringify([target.binding, String(folder.dev), String(folder.ino),
      String(folder.birthtimeNs), process.geteuid?.()]));
    const checks = modules.map(m => {
      if (m.domain === "iam" || m.locked?.includes("workflow")) fail("Review the workflow in source.");
      validateDeadlineSchedule(m.behavior, design.runtime + ":" + driver, m);
      const { version, first, notification, expireFrom } = m.behavior.schedule;
      const guard = m.behavior.workflowPolicy.guards[0];
      return { id: jobID(m.name, version), module: m.name, version, first, ...(notification && { notification }),
        ...(expireFrom && { expireFrom, afterMinutes:guard.afterMinutes, withinMinutes:guard.withinMinutes }) };
    });
    const timers = checks.filter(c => c.expireFrom);
    if (timers.length > 1 || timers.length && checks.some(c => c.notification))
      fail("Configure one expiry timer without notice profiles per dedicated service.");
    const expiry = !!timers.length && profiles.summary(ctx.root, design, revision, target, env);
    const notice = checks.some(c => c.notification) && profiles.summary(ctx.root, design, revision, target);
    const previous = data.deadlineStatus?.binding === target.binding ? data.deadlineStatus : null;
    const recent = data.runs.find(r => r.kind === "deadlines" && r.binding === target.binding);
    const unknown = data.runs.some(r => r.binding === target.binding && unresolved(r, data));
    return {
      ...target, checks, unknown,
      ...(notice && { notice, receipts: previous?.receipts }),
      ...(expiry && { expiry }),
      ...(previous && { queue: previous.queue, at: previous.at, latest: previous.latest }),
      review: digest(JSON.stringify([target.binding, previous?.at, recent?.id, recent?.status,
        ...(notice || expiry ? [profiles.seal({ notice, expiry })] : [])])),
    };
  } catch {
    return { blocked: "Check the generated workflow, named connection and dedicated service database first." };
  }
}

// Match all generated declarations, including extra entries absent from the
// editable projection. Read the immutable source snapshot, never project JS.
function supportsExpiry(files, go) {
  const text = file => files.get(file)?.data.toString("utf8");
  if (!go) return node.supports(file => text("src/core/" + file),false,true);
  return [
    ["schema/workflow_expiry.go","func RequireExpiry("],
    ["application/workflow_policy.go","!a.permitsExpiry("],
    ["application/service.go","a.expiry = req.Expiry"],
    ["application/expiry.go","queue.LiveExpiry("],
    ["core/http.go","a.bindExpiry("],
    ["core/expiry.go","identity.ExpiryProfile("],
    ["store/expiry.go",".AllowsExpiry("],
    ["jobs/expiry.go","func (s State) AllowsExpiry("],
    ["dispatch/expiry.go","func (c ExpiryClient) RunExpiry("],
  ].every(([file,marker]) => text("internal/" + file)?.includes(marker));
}
function checkSource(files, design, generatedModule) {
  const go = design.runtime === "go";
  const expected = new Map(design.modules.filter(m => m.behavior?.schedule).map(m => [m.name, m.behavior]));
  const text = file => files.get(file)?.data.toString("utf8");
  if (!expected.size) return false;
  const notices = [...expected.values()].some(b => b.schedule.notification);
  const expiry = [...expected.values()].some(b => b.schedule.expireFrom);
  if (go) {
    const source = text("cmd/deadlines/main_gen.go");
    if (!source?.startsWith("// Code generated by kimepop-go. DO NOT EDIT.") ||
        expiry && (!source.includes("expiryClient.RunExpiry(") || !supportsExpiry(files,true)) ||
        notices && (!source.includes("dispatch.NotifyDeadline(") || !source.includes("dispatch.ConfirmDeadline(") ||
          !source.includes(".MatchesGuard(")) ||
        !["TENANT_ID", "SERVICE_PURPOSE", '"needsReview"', '"overdue"', "q.Schedule(", "store.DeadlineStorage("].every(k => source.includes(k)))
      return false;
  } else if (!node.supports(file => text("src/core/" + file), notices, expiry)) return false;
  for (const [file, entry] of files) {
    const match = (go ? /^internal\/modules\/(.+)\/module_gen\.go$/ :
      /^src\/modules\/(.+)\/_generated\/schema\.js$/).exec(file);
    if (!match) continue;
    const name = match[1];
    const body = entry.data.toString("utf8");
    const generated = go ? generatedModule(body) : node.declaration(body, name);
    if (!generated?.schedule) continue;
    if (generated.schedule.expireFrom && !body.includes(go ? "schema.RequireExpiry(" : ".register(schema.$kimepopSchedule)"))
      return false;
    const visible = expected.get(name);
    if (!visible || !same(visible.schedule, generated.schedule) ||
        !same(visible.workflowPolicy, go ? generated.workflowPolicy : generated.policy)) return false;
    expected.delete(name);
  }
  return !expected.size;
}

function preflight(ctx, data, d) {
  const plan = preview(ctx, data);
  if (!plan || plan.blocked) fail(plan?.blocked || "Choose a deadline schedule first.");
  if (!Object.hasOwn(jobs, d.control) || typeof d.control !== "string" ||
      d.confirmed !== true || d.prepared !== true || d.version !== data.version ||
      d.binding !== plan.binding || d.review !== plan.review || (plan.unknown && d.control !== "status"))
    fail("Confirm the current deadline checks and connection. Refresh their status if the previous outcome is unknown.");
  const target = plan.queue?.find(j => j.id === d.job);
  if (d.control === "cancel" || d.control === "retry") {
    if (!target || (d.control === "cancel" ? !["waiting", "running"].includes(target.status) :
        target.status !== "failed" || !plan.checks.some(j => j.id === target.id)))
      fail("Refresh deadline status to review this check.");
  } else if (d.job !== undefined) fail("Review the exact set of deadline checks.");
  if (d.control === "run-once" && !plan.queue?.some(j => ["waiting", "running"].includes(j.status)))
    fail("Activate a deadline check and refresh its status first.");
  if (["activate", "run-once"].includes(d.control) &&
      plan.queue?.some(row => ["waiting", "running"].includes(row.status) &&
        !plan.checks.some(check => check.id === row.id)))
    fail("Cancel older active deadline schedules before proceeding.");
  const verified = ctx.read({ deadlineAccess: true });
  if (d.revision !== verified.revision || !verified.ready)
    fail("Regenerate this project's deadline checks and reopen the saved revision.");
  if (!["status", "cancel"].includes(d.control)) profiles.approve(d, plan);
  return plan;
}

const instant = value => {
  if (typeof value !== "string" || value.length > 40 || !Number.isFinite(Date.parse(value))) throw Error();
  return new Date(value).toISOString();
};
const count = (value, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw Error();
  return value;
};
function projectQueue(text, checks) {
  const names = new Map(checks.map(c => [digest(c.module), c.module]));
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length > 4096) throw Error();
  return Object.entries(parsed).map(([id, j]) => {
    const match = /^deadline-([0-9a-f]{64})-v([1-9][0-9]{0,9})$/.exec(id);
    const name = match && names.get(match[1]);
    // Retiring a declaration leaves its terminal queue history in place.
    // Never display an unknown identity or ignore live work for one.
    if (match && !name && j.ID === id && j.Kind === "deadlines" &&
        ["done", "cancelled", "failed"].includes(j.Status)) return null;
    if (!name || j.ID !== id || j.Kind !== "deadlines" || j.Tries < 1 ||
        !["waiting", "running", "failed", "done", "cancelled"].includes(j.Status)) throw Error();
    return {
      id, module: name, version: count(Number(match[2]), 2147483647), status: j.Status,
      attempt: count(j.Attempt, j.Tries), attempts: count(j.Tries, 16),
      ...(j.Status === "waiting" && { next: instant(j.Next) }),
      ...(j.Status === "running" && { until: instant(j.Until) }),
    };
  }).filter(Boolean).sort((a, b) => a.module.localeCompare(b.module) || b.version - a.version);
}
function projectCounts(text, checks) {
  const result = JSON.parse(text);
  const check = checks.find(c => c.module === result.module);
  if (!check || Object.keys(result).length !== (check.expireFrom ? 5 : 4)) throw Error();
  return { module: result.module, checkedAt: instant(result.checkedAt),
    ...(check.expireFrom && {expired:count(result.expired)}),
    overdue: count(result.overdue), needsReview: count(result.needsReview) };
}

// A source edit can remove the last worker from a service. Check that
// service's dedicated queue without running code from the working tree.
// These fixed queries read no business records and never create a queue.
async function readQueue(ctx, env, plan) {
  const { details, connect } = require("./database");
  const go = ctx.read().design.runtime === "go";
  const sqlite = plan.driver === "sqlite";
  const connection = details(plan.driver, env.DATABASE_URL, ctx.root, go ? "go" : "node");
  return connect(plan.driver, connection, env, async db => {
    const rows = async sql => sqlite ? db.prepare(sql).all() : (await db.query(sql)).rows;
    const tableExists = async table => (await rows(sqlite
      ? "SELECT 1 FROM sqlite_master WHERE type='table' AND name='" + table + "'"
      : "SELECT 1 WHERE to_regclass('" + table + "') IS NOT NULL")).length === 1;
    if (go) {
      if (!await tableExists("kp_records")) throw Error();
      if (!await tableExists("kp_job_queue")) return [];
    } else if (!(await rows("SELECT 1 FROM kp_documents WHERE collection='_control' AND record='write' AND payload='1'")).length)
      throw Error();
    const source = await rows(go ?
      "SELECT CASE WHEN length(body)<=33554432 THEN body END AS value, revision FROM kp_job_queue WHERE tenant='workflow-checks'" :
      "SELECT CASE WHEN length(payload)<=16777216 THEN payload END AS value FROM kp_documents WHERE collection='_deadline_checks' AND record='workflow-checks'");
    if (!source.length) return [];
    if (source.length !== 1 || typeof source[0].value !== "string" ||
        (go && !(Number(source[0].revision) > 0))) throw Error();
    return projectQueue(source[0].value, plan.checks);
  });
}

// Read fixed aggregate counters only. An unavailable receipt ledger must
// never be displayed as zero deliveries or undo a confirmed queue result.
async function deliveries(ctx, env, plan) {
  const { details, connect } = require("./database");
  const runtime = ctx.read().design.runtime;
  const sqlite = plan.driver === "sqlite";
  const connection = details(plan.driver, env.DATABASE_URL, ctx.root, runtime);
  return connect(plan.driver, connection, env, async db => {
    const state = sqlite ? "json_extract(payload,'$.state')" : "payload::jsonb ->> 'state'";
    const sql = runtime === "go"
      ? "SELECT state, count(*) AS total FROM kp_deadline_receipts GROUP BY state LIMIT 5"
      : "SELECT " + state + " AS state, count(*) AS total FROM kp_documents WHERE collection='_deadline_receipts' GROUP BY 1 LIMIT 5";
    const entries = sqlite ? db.prepare(sql).all() : (await db.query(sql)).rows;
    const totals = { queued: 0, dispatched: 0, accepted: 0, confirmed: 0 };
    for (const row of entries) {
      if (!Object.hasOwn(totals, row.state)) throw Error();
      totals[row.state] = count(Number(row.total));
    }
    return totals;
  });
}

async function inactive(ctx, data, revision, names, expected) {
  const verify = env => {
    const checked = ctx.read({ deadlineAccess: true });
    if (checked.revision !== revision || !checked.ready)
      fail("The deadline source changed. Regenerate the service and reopen it.");
    const plan = preview({ ...ctx, env: () => env }, data);
    if (!plan || plan.blocked) fail(plan?.blocked || "Review this service's saved schedule.");
    if (plan.unknown) fail("Refresh deadlines in Jobs to resolve the last operation before removing a schedule.");
    if (!names.length || new Set(names).size !== names.length ||
        names.some(name => !plan.checks.some(c => c.module === name)))
      fail("Choose a saved deadline schedule in this service.");
    return plan;
  };
  const env = ctx.env();
  const plan = verify(env);
  if (expected && expected.binding !== plan.binding)
    fail("The deadline connection changed. Review the schedule again before applying it.");
  let queue;
  try {
    queue = await readQueue(ctx, env, plan);
  } catch {
    fail("Cannot verify the deadline queue. Check the saved connection, migrations and database permissions.");
  }
  const confirmed = verify(ctx.env());
  if (confirmed.review !== plan.review || confirmed.binding !== plan.binding)
    fail("The source, connection or queue changed. Review the deadline schedule again.");
  const selected = queue.filter(j => names.includes(j.module));
  const active = selected.filter(j => ["waiting", "running"].includes(j.status));
  if (active.length) {
    const labels = active.slice(0, 5).map(j => j.module + " v" + j.version).join(", ");
    fail("Cancel " + active.length + " active " + (active.length === 1 ? "check" : "checks") +
      " in Jobs before removing the schedule (" + labels + (active.length > 5 ? "…" : "") + ").");
  }
  const checks = plan.checks.filter(c => names.includes(c.module)).map(({ id, module, version }) => {
    const status = selected.find(row => row.id === id)?.status;
    return { module, version, state: status ? status[0].toUpperCase() + status.slice(1) : "Inactive" };
  });
  return {
    binding: plan.binding,
    signature: digest(JSON.stringify([plan.review, checks, selected])),
    summary: { checks, database: plan.database, connection: plan.connection },
  };
}

// Enabling automation grants authority only to this open project session.
// History is durable. The operator identity and each dispatch token remain
// in memory and disappear on close, restart, pause or a scope change.
function automation(ctx, data) {
  const dispatched = new WeakMap();
  let consent, reason;
  const pause = message => {
    consent = undefined;
    reason = message;
  };
  function observe(operator) {
    if (consent && operator !== consent.operator) pause("Paused because the project operator changed.");
  }
  function status() {
    return {
      enabled: !!consent, since: consent?.since,
      reason: reason || (!consent && data.deadlineAutomation
        ? data.deadlineAutomation.paused ? "Paused by operator." : "Paused after the project host closed."
        : undefined),
    };
  }
  function check(d) {
    if (typeof d.enabled !== "boolean" || d.prepared !== true || d.confirmed !== true || d.version !== data.version ||
        d.enabled === !!consent) fail("Confirm this change to automatic checks.");
    if (!d.enabled) {
      if (d.binding !== consent.binding) fail("Review the active deadline checks before pausing.");
      return;
    }
    const plan = preflight(ctx, data, { ...d, control: "run-once" });
    if (!plan.checks.every(check => plan.queue.some(j => j.id === check.id)))
      fail("Activate all declared checks before starting automatic scans.");
    profiles.approve(d, plan);
  }
  function update(d, operator) {
    if (!d.enabled) return pause("Paused by operator.");
    consent = { operator, binding: d.binding, revision: d.revision, since: Date.now(), gateway: profiles.authorization(d) };
    reason = "";
  }
  function ready(plan = preview(ctx, data)) {
    if (!consent) return;
    if (plan?.binding !== consent.binding) return pause("Paused because the source or connection changed.");
    if (profiles.seal(plan) !== consent.gateway || (plan.notice || plan.expiry) && !consent.gateway)
      return pause(plan.expiry ? "Paused because the expiry profile or credential changed. Review setup in Jobs." :
        "Paused because the private gateway profile changed. Review it before restarting checks.");
    if (plan.unknown) return pause("Paused. Refresh deadline status before authorizing another check.");
    const jobs = plan.queue?.filter(j => ["waiting","running"].includes(j.status));
    if (!jobs?.length || jobs.some(j => !plan.checks.some(check => check.id === j.id)))
      return pause("Paused. Review the current queue before starting more checks.");
    return jobs;
  }
  function next(now = Date.now()) {
    const jobs = ready();
    if (!jobs || jobs.some(j => j.status === "running" && Date.parse(j.until) > now) ||
        !jobs.some(j => Date.parse(j.next || j.until) <= now)) return;
    const command = { action: "deadlines", control: "run-once", id: randomUUID(),
      binding: consent.binding, revision: consent.revision };
    const plan = preview(ctx, data);
    if (!ready(plan)) return;
    profiles.approve(command, plan);
    dispatched.set(command, consent);
    return command;
  }
  const authorized = command => !!consent && dispatched.get(command) === consent && !!ready();
  return { observe, status, pause, check, update, ready, next, authorized, active: () => !!consent };
}

async function run(ctx, data, d, receipt, signal, authorized) {
  const plan = preview(ctx, data);
  if (!plan || plan.binding !== d.binding) fail("Review the current deadline connection first.");
  const go = ctx.read().design.runtime === "go";
  const directory = fs.mkdtempSync(path.join(ctx.stateDir, "deadlines-"));
  const cwd = ctx.root;
  const bin = go ? path.join(directory, process.platform === "win32" ? "check.exe" : "check") : process.execPath;
  let invoked = false;
  let verifiedEnv;
  try {
    // Run the compiler without database, signing, IAM or other project secrets.
    const clean = toolEnvironment(ctx.env());
    if (go) await tool("go", ["build", "-mod=readonly", "-o", bin, "./cmd/deadlines"], {
      cwd, env: { ...clean, GOPROXY: "off", GOTOOLCHAIN: "local" }, signal,
    });
    const call = async (control, job) => {
      if (control === "run-once" && authorized && !authorized(d))
        fail("Automatic checks paused before this scan started.");
      // Bind the exact private values supplied to this invocation. Reading
      // settings again after approval could pick up a different connection.
      const env = ctx.env();
      const { DB_DRIVER, DATABASE_URL } = env;
      const verified = ctx.read({ deadlineAccess: true });
      if (!verified.ready || verified.revision !== d.revision ||
          preview({ ...ctx, env: () => env }, data)?.binding !== d.binding)
        fail("The deadline source or connection changed. Reopen this service.");
      if (!["status", "cancel"].includes(control) && (plan.notice || plan.expiry) &&
          (!profiles.authorization(d) || profiles.authorization(d) !== profiles.seal(preview(ctx, data))))
        fail("The private worker profile changed. Review it before continuing.");
      const gateway = control === "run-once" || plan.expiry && ["activate","retry"].includes(control)
        ? profiles.environment(d, ctx, plan, directory) : {};
      const args = go ? [] : ["src/core/jobs/deadlines.js"];
      verifiedEnv = env;
      invoked = true;
      const { output } = await tool(bin, [...args, control, ...(job ? [job] : [])], {
        cwd, env: { ...clean, DB_DRIVER, DATABASE_URL, ...gateway }, signal, limit: 75000, collect: true,
      });
      return output.trim();
    };
    const result = await call(d.control, d.job);
    const latest = d.control === "run-once" && result ? projectCounts(result, plan.checks) : plan.latest;
    const queue = projectQueue(d.control === "status" ? result : await call("status"), plan.checks);
    const receipts = plan.notice && queue.length && await deliveries(ctx, verifiedEnv, plan).catch(() => undefined);
    data.deadlineStatus = { binding: plan.binding, queue, at: Date.now(), ...(latest && { latest }),
      ...(receipts && { receipts }) };
    if (d.control === "status") {
      // An observed queue allows the operator to review the next command.
      // It does not turn a missing scan result into a successful receipt.
      for (const entry of data.runs)
        if (entry.kind === "deadlines" && entry.binding === plan.binding &&
            entry.status === "Outcome unknown" && !entry.queueCheckedAt)
          entry.queueCheckedAt = data.deadlineStatus.at;
    }
    receipt.message = d.control === "run-once" ? result ?
      (latest.expired !== undefined ? latest.expired + " records expired. Review service history for the committed changes." :
        plan.notice ? "One scan finished. Check gateway totals in Jobs. Acceptance alone does not confirm delivery." :
        "One count-only scan finished. See Deadline checks for the totals.") : "No check was due. Review the next scheduled time." :
      "Verified the saved deadline queue. No workflow decisions were made.";
  } catch (e) {
    if (invoked && d.control !== "status")
      fail("Outcome unknown. Refresh deadline status before performing another operation. No command will be resent.");
    if (e instanceof UserError) throw e;
    fail("Could not check this queue. Confirm dependencies, database migration and activation before checking again.");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = { jobs, checkSource, supportsExpiry, preview, preflight, run, automation, projectQueue, projectCounts, unresolved, inactive };
