// Durable deadline jobs. Mutations run under the SQL adapter's transaction
// and write guard. Claim commits before any scanning starts.
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const iso = (millis) => new Date(millis).toISOString();
const invalid = () => { throw Error("Invalid schedule or expired lease."); };
const key = /^deadline-[0-9a-f]{64}-v[1-9][0-9]{0,9}$/;

function following(job, now) {
  if (!job.Zone) {
    const duration = Number(/^@every ([1-9][0-9]{0,5})m$/.exec(job.Cron)?.[1]);
    if (!Number.isInteger(duration) || duration > 525600) invalid();
    return iso(Math.floor(now / 1000) * 1000 + duration * 60000);
  }
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: job.Zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  });
  const local = (time) => {
    const parts = Object.fromEntries(formatter.formatToParts(time).map(p => [p.type, Number(p.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  };
  // Use UTC arithmetic on the wall-clock values only. Resolve the offset
  // separately on each date. A missing wall time has no matching instant,
  // and a repeated wall time takes the earliest of its matching instants.
  const day = 86400000;
  const start = Math.floor(local(now) / day) * day;
  const clock = (local(Date.parse(job.At)) % day + day) % day;
  const closed = new Set(job.Holidays);
  for (let n = 1; n <= 3000; n++) {
    const target = start + n * day + clock;
    if (closed.has(iso(target).slice(0, 10))) continue;
    if (job.Weekdays?.length && !job.Weekdays.includes(new Date(target).getUTCDay() || 7)) continue;
    let first = Infinity;
    for (const sample of [target - day, target, target + day]) {
      const instant = target - (local(sample) - sample);
      if (instant > now && local(instant) === target) first = Math.min(first, instant);
    }
    if (Number.isFinite(first)) return iso(first);
  }
  invalid();
}

function record(job, action, now) {
  job.History.push({ At: iso(now), Action: action, Attempt: job.Attempt });
  if (job.History.length > 128) job.History = job.History.slice(-128);
}
function failed(job, action, now) {
  job.Status = job.Attempt >= job.Tries ? "failed" : "waiting";
  if (job.Status === "waiting")
    job.Next = iso(now + 1000 * Math.min(86400, (job.Backoff || 1) * 2 ** (job.Attempt - 1)));
  delete job.Token;
  delete job.Until;
  record(job, action, now);
}
function matches(job, spec) {
  const { Status, Next, Attempt, Progress, Token, Until, History, ...installed } = job;
  return isDeepStrictEqual(spec, installed);
}
function claim(queue, tasks, now) {
  let active = false;
  let next;
  for (const job of Object.values(queue)) {
    if (job.Status === "running") {
      if (Date.parse(job.Until) > now) active = true;
      else failed(job, "timeout", now);
    }
    if (job.Status !== "waiting" || Date.parse(job.Next) > now) continue;
    if (!matches(job, tasks.get(job.ID))) invalid();
    if (!job.Attempt && job.SkipAfter && now > Date.parse(job.Next) + 60000 * job.SkipAfter) {
      job.Next = following(job, now);
      record(job, "missed", now);
      continue;
    }
    if (!next || Date.parse(job.Next) < Date.parse(next.Next) ||
        (job.Next === next.Next && job.ID < next.ID)) next = job;
  }
  if (active || !next) return;
  next.Status = "running";
  next.Attempt++;
  next.Progress = 0;
  next.Token = randomUUID();
  next.Until = iso(now + 60000);
  record(next, "leased", now);
  return { ID: next.ID, Token: next.Token, Until: next.Until };
}

function transition(queue, tasks, action, now, id, lease, validId, validKind) {
  const rows = Object.entries(queue);
  if (rows.length > 4096 || rows.some(([name, j]) => !validId(name) || j.ID !== name ||
      !validKind(j.Kind) || !Array.isArray(j.History) || !Number.isFinite(Date.parse(j.Next)) ||
      !["running", "waiting", "done", "cancelled", "failed"].includes(j.Status))) invalid();
  if (action === "activate") {
    let count = rows.length;
    for (const spec of tasks.values()) {
      const old = queue[spec.ID];
      if (!validId(spec.ID) || !validKind(spec.Kind) || (old && !matches(old, spec))) invalid();
      if (old) continue;
      if (++count > 4096) invalid();
      const entry = { ...spec, Status: "waiting", Next: spec.At, Attempt: 0, Progress: 0, History: [] };
      record(entry, "scheduled", now);
      queue[entry.ID] = entry;
    }
    return;
  }
  if (action === "claim") return claim(queue, tasks, now);
  if (action === "status") return Object.fromEntries(rows.map(([key, row]) => {
    // Only operator-owned schedule facts may leave the worker.
    const { ID, Kind, Status, At, Next, Until, Tries, Attempt, Progress, Cron, Zone, Backoff, SkipAfter } = row;
    const History = row.History.map(({ At, Action, Attempt }) => ({ At, Action, Attempt }));
    return [key, { ID, Kind, Status, At, Next, Until, Tries, Attempt, Progress, Cron, Zone, Backoff, SkipAfter, History }];
  }));
  if (!validId(id) || !Object.hasOwn(queue, id)) invalid();
  const job = queue[id];
  if (action === "retry") {
    if (job.Status !== "failed" || !matches(job, tasks.get(id))) invalid();
    job.Status = "waiting";
    job.Attempt = 0;
    job.Next = iso(now);
  } else if (action === "cancel") {
    if (!["waiting", "running"].includes(job.Status)) invalid();
    job.Status = "cancelled";
  } else {
    if (job.Status !== "running" || !lease?.Token || job.Token !== lease.Token || Date.parse(job.Until) <= now)
      invalid();
    if (action === "fail") return failed(job, "failure", now);
    if (action !== "complete") invalid();
    job.Progress = 100;
    job.Status = "done";
    if (job.Cron || job.Zone) {
      job.Next = following(job, now);
      job.Status = "waiting";
      job.Attempt = 0;
    }
  }
  delete job.Token;
  delete job.Until;
  record(job, action, now);
}

function apply(queue, tasks, action, now, id, lease) {
  return transition(queue, tasks, action, now, id, lease, value => key.test(value), kind => kind === "deadlines");
}
module.exports = { apply, following, transition };
