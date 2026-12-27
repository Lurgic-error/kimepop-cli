// Optional general jobs in a dedicated service database. Handler code belongs
// to the application. Only stable identifiers and schedule facts are durable.
const sql = require("../db/sql");
const { transition } = require("./deadline-queue");
const table = "kp_worker_queues";
const valid = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value) && !(value in Object.prototype);
const check = (ok) => {
  if (!ok) throw Error("Invalid queue, handler or schedule.");
};

async function install() {
  check(!sql.inTransaction());
  await sql.transaction(async (tx) => {
    check(["pg", "better-sqlite3"].includes(tx.client.config.client));
    if (!(await tx.schema.hasTable(table)))
      await tx.schema.createTable(table, (t) => {
        t.string("tenant", 96).primary();
        t.text("snapshot").notNullable();
      });
  });
}

function workers({ tenant, handlers, now = Date.now }) {
  const registered = new Map(Object.entries(handlers));
  check(
    valid(tenant) &&
      registered.size &&
      [...registered].every(([kind, fn]) => valid(kind) && typeof fn === "function"),
  );
  const allowed = (kind) => registered.has(kind);
  function change(action, id, lease, spec) {
    return sql.transaction(async (tx) => {
      const stored = await tx(table).where({ tenant }).first();
      const queue = stored ? JSON.parse(stored.snapshot) : {};
      const tasks = new Map();
      for (const job of Object.values(queue)) {
        const { Status, Next, Until, Attempt, Progress, Token, History, Occurrence, ...definition } = job;
        tasks.set(job.ID, definition);
      }
      if (spec) tasks.set(id, spec);
      const timestamp = now();
      check(Number.isSafeInteger(timestamp));
      // A retry changes Next. Preserve the occurrence identity until the
      // handler completes, even across lease loss and operator retries.
      const occurrences = new Map();
      for (const job of Object.values(queue)) {
        occurrences.set(job.ID, job.Occurrence || job.Next);
        delete job.Occurrence;
      }
      let result;
      if (action === "compact") {
        check(Number.isSafeInteger(id) && id <= timestamp);
        result = 0;
        for (const [name, job] of Object.entries(queue)) {
          if (["done", "cancelled"].includes(job.Status) && Date.parse(job.History.at(-1)?.At) < id) {
            delete queue[name];
            result++;
          }
        }
      } else if (action === "progress") {
        const job = queue[id];
        check(job?.Status === "running" && job.Token === lease.Token && Date.parse(job.Until) > timestamp);
        check(Number.isInteger(lease.percent) && lease.percent >= job.Progress && lease.percent < 100);
        job.Progress = lease.percent;
      } else result = transition(queue, tasks, action, timestamp, id, lease, valid, allowed);
      for (const job of Object.values(queue)) {
        job.Occurrence =
          action === "complete" && id === job.ID ? job.Next : occurrences.get(job.ID) || job.Next;
      }
      if (action === "status") return Object.values(result);
      const snapshot = JSON.stringify(queue);
      check(Buffer.byteLength(snapshot) <= 8 * 1024 * 1024);
      if (stored && snapshot !== stored.snapshot) await tx(table).where({ tenant }).update({ snapshot });
      if (!stored && spec) await tx(table).insert({ tenant, snapshot });
      if (action === "compact") return result;
      if (action === "claim" && result) {
        const job = queue[result.ID];
        return { lease: result, kind: job.Kind, attempt: job.Attempt, due: job.Occurrence };
      }
    });
  }
  return {
    async schedule(spec) {
      const { id, kind, at, tries = 3, intervalMinutes = 0, backoff = 1 } = spec;
      check(
        Object.keys(spec).every((k) =>
          ["id", "kind", "at", "tries", "intervalMinutes", "backoff"].includes(k),
        ),
      );
      check(
        valid(id) &&
          allowed(kind) &&
          Number.isSafeInteger(at) &&
          at >= 0 &&
          at <= 253402300799999 &&
          Number.isInteger(tries) &&
          tries >= 1 &&
          tries <= 16 &&
          Number.isInteger(backoff) &&
          backoff >= 1 &&
          backoff <= 86400 &&
          Number.isInteger(intervalMinutes) &&
          intervalMinutes >= 0 &&
          intervalMinutes <= 525600,
      );
      return change("activate", id, null, {
        ID: id,
        Kind: kind,
        At: new Date(at).toISOString(),
        Tries: tries,
        Backoff: backoff,
        Cron: intervalMinutes ? "@every " + intervalMinutes + "m" : "",
      });
    },
    compact: (before) => change("compact", before),
    status: () => change("status"),
    cancel: (id) => change("cancel", id),
    retry: (id) => change("retry", id),
    async runOnce() {
      check(!sql.inTransaction());
      const task = await change("claim");
      if (!task) return false;
      const { lease, kind, attempt, due } = task;
      let success = false;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(0, Date.parse(lease.Until) - now()));
      try {
        const progress = (percent) => change("progress", lease.ID, { ...lease, percent });
        await registered.get(kind)({
          tenant,
          id: lease.ID,
          kind,
          attempt,
          due,
          progress,
          signal: controller.signal,
        });
        success = true;
      } catch {
        // Never persist provider messages, stack traces or secrets.
      } finally {
        clearTimeout(timer);
      }
      await change(success ? "complete" : "fail", lease.ID, lease);
      return true;
    },
  };
}
module.exports = { install, workers };
