// node src/core/jobs/deadlines.js activate | status | run-once | serve
// node src/core/jobs/deadlines.js cancel <id> | retry <id>
// node src/core/jobs/deadlines.js confirm < signed-delivery.json
// A dedicated service database is required. Only an explicit expiry
// schedule accepts a narrowly scoped service credential.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { apply, following } = require("./deadline-queue");
const delivery = require("./deadline-notices");
const invalid = () => { throw Error("Invalid deadline configuration."); };
const key = { collection: "_deadline_checks", record: "workflow-checks" };
const table = "kp_documents";

function supports(read, notices = false, expiry = false) {
  if (expiry && (!read("jobs/deadlines.js")?.includes(".dispatchExpiry(") ||
      !read("jobs/expiry.js")?.includes("async function checkExpiry(") ||
      !read("utils/controllerCallback.js")?.includes('require("../jobs/expiry").principal(') ||
      !read("schemas/baseFields.js")?.includes("schema.$kimepopJournal = true;") ||
      !read("builders/buildMakeRepository.js")?.includes('require("../jobs/expiry").checkExpiry('))) return false;
  if (notices && (!read("jobs/deadlines.js")?.includes("delivery.dispatchDeadline(") ||
      !read("jobs/deadlines.js")?.includes("delivery.confirmDeadline(") ||
      !read("jobs/deadlines.js")?.includes("delivery.matchesGuard(") ||
      !read("jobs/deadline-notices.js")?.includes("function matchesGuard(") ||
      !read("jobs/deadline-notices.js")?.includes("async function dispatchDeadline("))) return false;
  return read("jobs/deadlines.js")?.includes("async function runDeadlineWorker(") &&
    read("jobs/deadline-queue.js")?.includes("function claim(queue, tasks, now)") &&
    read("utils/workflow.js")?.includes("const policyFingerprint =") &&
    read("utils/workflow-policy.mjs")?.includes("export function deadline(");
}

// Only read the generator's literal data fields. A service with authored
// middleware or application hooks never runs that code in the worker.
function policyData(text) {
  const workflow = text.match(/^  schema\.\$kimepopWorkflow = require\("[^"]+"\)\.bindWorkflow\((\{[^\n]+\}), \{[^{}\n]*\}(?:, \{|\);)$/m);
  if (!workflow) invalid();
  return JSON.parse(workflow[1]);
}
function declaration(text, name) {
  if (!text?.includes("schema.$kimepopSchedule = ")) return;
  const match = text.match(/^  schema\.\$kimepopSchedule = (\{[^\n]+\});$/m);
  if (!match) invalid();
  const entry = JSON.parse(match[1]);
  entry.policy = policyData(text);
  const { schedule: s, policy } = entry;
  if (Object.hasOwn(s || {}, "expireFrom")) {
    require("./expiry").validate(entry);
    if (entry.expiry.policy !== require("../utils/workflow").policyFingerprint(policy)) invalid();
  }
  if (name !== entry.key || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(entry.collection) ||
      !Number.isInteger(s?.version) || s.version < 1 || s.version > 2147483647 ||
      !Number.isInteger(s.attempts) || s.attempts < 1 || s.attempts > 16 ||
      !Number.isFinite(Date.parse(s.first)) || !s.first.endsWith("Z") ||
      !Number.isInteger(s.minutes) || s.minutes < 0 || s.minutes > 525600 ||
      s.notification !== undefined && (!delivery.valid(s.notification) ||
        !policy?.guards?.some(g => delivery.matchesGuard(s.notification, g))) ||
      !policy?.guards?.some(g => g.withinMinutes > 0)) invalid();
  return entry;
}

function load() {
  const tasks = new Map();
  const entries = new Map();
  function visit(folder, prefix) {
    for (const child of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!child.isDirectory()) continue;
      const dir = path.join(folder, child.name);
      if (!fs.readdirSync(dir).some(file => file.endsWith(".spec.js"))) continue;
      const file = path.join(dir, "_generated", "schema.js");
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) invalid();
      const name = prefix + child.name;
      const entry = declaration(fs.readFileSync(file, "utf8"), name);
      if (entry) {
        const { schedule: s, policy } = entry;
        const ID = "deadline-" + createHash("sha256").update(name).digest("hex") + "-v" + s.version;
        const job = { ID, Kind: "deadlines", At: s.first, Tries: s.attempts };
        if (s.expireFrom) job.Expiry = require("./expiry").binding(entry);
        if (s.notification) {
          const n = s.notification;
          job.Notification = createHash("sha256").update(JSON.stringify([
            n.team, n.template, n.escalation, n.after, require("../utils/workflow").policyFingerprint(policy),
            ...(n.from ? [n.from, n.to] : []),
          ])).digest("hex");
        }
        if (s.minutes) job.Cron = "@every " + s.minutes + "m";
        if (s.backoff) job.Backoff = s.backoff;
        if (s.skipAfter) job.SkipAfter = s.skipAfter;
        if (s.zone) {
          job.Zone = s.zone;
          if (policy.calendar?.weekdays) job.Weekdays = policy.calendar.weekdays;
          if (policy.calendar?.holidays) job.Holidays = policy.calendar.holidays;
        }
        if (tasks.has(ID) || tasks.size >= 4096) invalid();
        tasks.set(ID, job);
        entries.set(ID, entry);
      }
      visit(dir, name + "/");
    }
  }
  visit(path.resolve(__dirname, "../../modules"), "");
  if (!tasks.size) invalid();
  return { tasks, entries };
}

async function scan(sql, driver, lease, entry, env) {
  const { deadline } = require("../utils/workflow-policy.mjs");
  const digest = require("../utils/workflow").policyFingerprint(entry.policy);
  const now = Date.now();
  const result = { module: entry.key, overdue: 0, needsReview: 0, checkedAt: new Date(now).toISOString() };
  const timer = entry.schedule.expireFrom && require("./expiry");
  let columns = driver === "sqlite" ?
    "json_extract(payload, '$.status') AS status, json_extract(payload, '$.isArchived') AS archived, " +
    "json_extract(payload, '$.version') AS revision, json_extract(payload, '$.metadata.workflow.enteredAt') AS entered, " +
    "json_extract(payload, '$.metadata.workflow.fingerprint') AS digest" :
    "payload::jsonb ->> 'status' AS status, payload::jsonb ->> 'isArchived' AS archived, " +
    "payload::jsonb ->> 'version' AS revision, payload::jsonb #>> '{metadata,workflow,enteredAt}' AS entered, " +
    "payload::jsonb #>> '{metadata,workflow,fingerprint}' AS digest";
  if (timer) {
    const field = entry.expiry.idField; // validated simple identifier in declaration()
    columns += driver === "sqlite" ? ", json_extract(payload, '$." + field + "') AS publicid"
      : ", payload::jsonb ->> '" + field + "' AS publicid";
    result.expired = 0;
  }
  let cursor = "";
  for (;;) {
    if (Date.now() >= Date.parse(lease.Until)) invalid();
    // Bounded reads let writers through between pages. Never fetch record
    // content, user names or reviewer history. Results are advisory counts.
    const rows = await sql.transaction(tx => tx(table).where({ collection: entry.collection })
      .where("record", ">", cursor).orderBy("record").limit(128).select("record", tx.raw(columns)));
    for (const row of rows) {
      if (row.archived === 1 || row.archived === "true") continue;
      if (row.digest !== digest || !Number.isFinite(Date.parse(row.entered))) {
        result.needsReview++;
        continue;
      }
      let late = false;
      for (const g of entry.policy.guards) {
        if (g.from !== row.status || !g.withinMinutes) continue;
        const due = Date.parse(deadline(row.entered, g.withinMinutes, entry.policy.calendar));
        if (timer && now <= due && now >= Date.parse(deadline(row.entered, g.afterMinutes, entry.policy.calendar))) {
          await timer.dispatchExpiry(sql, env, entry, lease, row);
          const current = await sql.transaction(tx => tx(table).where({ collection:entry.collection, record:row.record })
            .first(tx.raw(columns)));
          if (!current || current.status !== "expired" || current.publicid !== row.publicid ||
              Number(current.revision) !== Number(row.revision) + 1) invalid();
          result.expired++;
        }
        if (!(now > due)) continue;
        late = true;
        if (entry.schedule.notification) {
          if (!delivery.matchesGuard(entry.schedule.notification, g)) continue;
          // Recheck the live lease and policy clock under the write guard.
          // Never make the actual HTTPS request with a transaction open.
          const current = async tx => {
            const state = await tx(table).where(key).first("payload");
            const active = state && JSON.parse(state.payload)[lease.ID];
            if (!active || active.Status !== "running" || active.Token !== lease.Token ||
                !(Date.parse(active.Until) > Date.now())) invalid();
            const record = await tx(table).where({ collection: entry.collection, record: row.record })
              .first(tx.raw(columns));
            return !!record && ["revision", "digest", "entered", "status", "archived"].every(k => row[k] === record[k]);
          };
          await delivery.dispatchDeadline(sql, env, entry.schedule.notification,
            { module: entry.key, record: row.record }, due, now, current);
        }
        break;
      }
      if (late) result.overdue++;
    }
    if (rows.length < 128) return result;
    cursor = rows.at(-1).record;
  }
}

async function runDeadlineWorker(args, env) {
  const [action, id] = args;
  const driver = env.DB_DRIVER;
  const uri = env.DATABASE_URL;
  if (!["activate", "status", "run-once", "serve", "cancel", "retry", "confirm"].includes(action) ||
      args.length !== (["cancel", "retry"].includes(action) ? 2 : 1) ||
      env.KIMEPOP_TENANT_MODE || env.TENANT_ID || env.SERVICE_PURPOSE || !uri ||
      !["postgres", "sqlite"].includes(driver) || require("../../../package.json").kimepop?.database !== driver ||
      (driver === "sqlite" && !fs.lstatSync(uri).isFile())) invalid();
  const { tasks, entries } = load();
  if (action !== "cancel" && action !== "status" && action !== "confirm")
    for (const entry of entries.values()) if (entry.schedule.expireFrom) require("./expiry").profile(env,entry);
  const sql = require("../db/sql");
  const change = (op, lease) => sql.transaction(async tx => {
    const row = await tx(table).where(key).first("payload");
    if (!row && op !== "activate" && op !== "status") invalid();
    const queue = row ? JSON.parse(row.payload) : {};
    const result = apply(queue, tasks, op, Date.now(), lease?.ID || id, lease);
    if (op !== "status") {
      const payload = JSON.stringify(queue);
      if (Buffer.byteLength(payload) > 16 * 1024 * 1024) invalid();
      if (!row) await tx(table).insert({ ...key, payload });
      else if (row.payload !== payload && await tx(table).where(key).update({ payload }) !== 1) invalid();
    }
    return result;
  });
  const output = report => process.stdout.write(JSON.stringify(report) + "\n");
  let stopping = false;
  const stop = () => { stopping = true; };
  await sql.connect({ driver, uri });
  try {
    await sql.verifySchema();
    if (action === "status") return output(await change("status"));
    if (action === "confirm") {
      if (![...entries.values()].some(entry => entry.schedule.notification)) invalid();
      return await delivery.confirmDeadline(sql, env, process.stdin);
    }
    if (action !== "serve" && action !== "run-once") return await change(action);
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    while (!stopping) {
      const lease = await change("claim");
      if (lease) {
        let report;
        try { report = await scan(sql, driver, lease, entries.get(lease.ID), env); }
        catch (error) {
          await change("fail", lease);
          throw error;
        }
        // Recheck cancellation and expiry under the write guard. Never
        // publish the result of a stale or superseded attempt.
        await change("complete", lease);
        output(report);
      }
      if (action === "run-once") return;
      await delay(1000);
    }
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    await sql.disconnect();
  }
}

if (require.main === module) runDeadlineWorker(process.argv.slice(2), process.env).catch(() => {
  process.stderr.write("Deadline check failed. Verify database, scope, activation and job version.\n");
  process.exitCode = 1;
});
module.exports = { supports, declaration, policyData, following, supportsNotifications: true };
