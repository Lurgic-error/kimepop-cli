// Fixed, read-only previews and review-bound calls to the installed Go CLI.
// The browser supplies a saved logical target, never SQL, a DSN or a digest.
const { UserError } = require("../utils/project");
const fail = (message) => {
  throw new UserError(message);
};
const writable = new Set(["maintain", "repair", "backfill"]);
const safeCount = (n) => Number.isSafeInteger(n) && n >= 0;
const identifier = /^[a-z][a-z0-9_]*$/i;
const moduleName = (value) => typeof value === "string" && value.split("/").every((s) => identifier.test(s));
const supported = (design) =>
  design?.runtime === "go" &&
  ["sqlite", "postgres"].includes(design.database) &&
  !design.enterprise &&
  !!design.modules?.length;
const scopeError = "Review one maintenance task for a saved Go project on SQLite or PostgreSQL.";
const malformed = () =>
  fail("No verified database result. Check the installed Go CLI and the current migration history.");
function list(values, accepts) {
  if (values === undefined) return [];
  if (
    !Array.isArray(values) ||
    values.some((v) => typeof v !== "string" || !accepts(v)) ||
    new Set(values).size !== values.length
  )
    malformed();
  return values;
}
function allowed(design) {
  const source = new Map(design.modules.filter((m) => m.domain !== "iam" && !m.iam).map((m) => [m.name, m]));
  const mod = (name) => moduleName(name) && source.has(name);
  const field = (name) => {
    const [module, key, ...rest] = name.split(".");
    return (
      !rest.length &&
      mod(module) &&
      !!key &&
      identifier.test(key) &&
      source.get(module).fields.some((f) => f.name === key)
    );
  };
  return { mod, field };
}
function validate(design, request) {
  const { maintenance: kind, target } = request;
  const { mod, field } = allowed(design);
  if (
    !supported(design) ||
    request.wholeProject !== true ||
    !request.settings ||
    Object.keys(request).some(
      (key) => !["revision", "wholeProject", "settings", "maintenance", "target"].includes(key),
    ) ||
    !(kind === "inspect" || writable.has(kind)) ||
    (kind === "repair" || kind === "backfill"
      ? typeof target !== "string" || !(field(target) || (kind === "repair" && mod(target)))
      : Object.hasOwn(request, "target"))
  )
    fail(scopeError);
}
function confirm(request, pending) {
  if (
    pending?.kind !== request.kind ||
    !pending.plan.approval ||
    request.count !== pending.plan.count ||
    request.existing !== pending.plan.existing ||
    request.target !== pending.target ||
    typeof request.actor !== "string" ||
    !/^[a-z0-9_.@-]{1,128}$/i.test(request.actor) ||
    Object.keys(request).some(
      (k) => !["id", "kind", "actor", "confirmed", "count", "existing", "target"].includes(k),
    )
  )
    fail("Confirm the original task, target and counts with your operator ID.");
}
async function execute(design, run, connection, kind, target, approval, actor) {
  const args = ["migrate", kind];
  if (kind === "repair" || kind === "backfill") args.push(target);
  if (approval) {
    if (connection.restricted) fail("Use a database owner connection to make this change.");
    args.push("--approve", approval);
  } else args.push("--preview");
  const raw = await run(args, null, actor, { environment: connection.values });
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    malformed();
  }
  if (
    data?.operation !== kind ||
    data.committed !== !!approval ||
    typeof data.pending !== "boolean" ||
    !safeCount(data.count) ||
    !safeCount(data.existing) ||
    data.target !== (kind === "repair" || kind === "backfill" ? target : undefined)
  )
    malformed();
  const { mod, field } = allowed(design);
  const common = { database: connection.profile.database, restricted: connection.restricted };
  if (kind === "inspect") {
    if (
      data.approval ||
      data.target ||
      (!data.pending && !safeCount(data.databaseBytes)) ||
      (data.plans !== undefined && !Array.isArray(data.plans))
    )
      malformed();
    const plans = (data.plans || []).map((plan) => {
      if (!mod(plan?.module) || !["index", "scan", "other"].includes(plan.lookup)) malformed();
      return {
        module: plan.module,
        lookup: plan.lookup,
        candidates: list(plan.candidates, (k) => field(plan.module + "." + k)),
      };
    });
    return {
      ...common,
      plans,
      pending: data.pending,
      databaseBytes: data.databaseBytes,
      repairs: list(data.repairs, (name) => mod(name) || field(name)),
      backfills: list(data.backfills, field),
    };
  }
  const { count, existing, batch } = data;
  const tables = list(data.tables, (name) => /^kp_(?:records|(?:native|summary)_[a-z0-9_]+)$/.test(name));
  if (
    (kind === "backfill") !== data.pending ||
    (kind === "maintain"
      ? data.target !== undefined || count !== tables.length || !count || existing || batch
      : tables.length ||
        ((kind === "backfill" || target.includes(".")) &&
          (!safeCount(batch) || batch < 1 || batch > 1000 || existing || count > batch)))
  )
    malformed();
  if (
    !approval && (count || existing)
      ? typeof data.approval !== "string" || !/^[a-f0-9]{64}$/.test(data.approval)
      : data.approval !== undefined
  )
    malformed();
  return { ...common, count, existing, batch, tables, approval: data.approval };
}
module.exports = { supported, validate, confirm, execute, writable };
