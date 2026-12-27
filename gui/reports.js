// Reports only consume the generated list endpoint. No collection or projection
// names, service addresses, arbitrary query predicates or file paths from clients.
const path = require("node:path");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { digest, readJSON, writeJSON } = require("./settings");
const { UserError } = require("../utils/project");

const limit = 500,
  pageSize = 50,
  maxGroups = 60;
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const active = new Set();
const fail = (message) => {
  throw new UserError(message);
};
function choices(values) {
  return Array.isArray(values) &&
    values.length &&
    values.length <= maxGroups &&
    new Set(values).size === values.length &&
    values.every((v) => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,62}$/.test(v))
    ? values
    : [];
}
function dimensions(mod) {
  const groups = { month: "Creation month (UTC)" };
  const options = new Map();
  const statuses = choices(mod.statuses);
  if (statuses.length) {
    groups.status = "Workflow status";
    options.set("status", statuses);
  }
  for (const f of mod.fields) {
    if (
      f.type !== "enum" ||
      f.conditionalVisibility ||
      f.options?.visibleWhen ||
      f.array ||
      typeof f.arg !== "string" ||
      !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(f.name) ||
      f.name in groups ||
      /^_|password|token|secret|credential|passkey|otp|key|authorization/i.test(f.name)
    )
      continue;
    const values = choices(f.arg.split(","));
    if (values.length) {
      groups[f.name] = f.name + " (enum)";
      options.set(f.name, values);
    }
  }
  return { groups, options, statuses };
}

function validDay(v) {
  return (
    typeof v === "string" &&
    (!v ||
      (/^\d{4}-\d\d-\d\d$/.test(v) &&
        Number.isFinite(Date.parse(v)) &&
        new Date(v).toISOString().slice(0, 10) === v))
  );
}
function validate(input, dimensions) {
  const { name, scope, status, from, to, group } = input || {};
  if (
    !input ||
    Object.keys(input).length !== 6 ||
    typeof name !== "string" ||
    !/^[\p{L}\p{N}][\p{L}\p{N} _()-]{0,59}$/u.test(name) ||
    name.trim() !== name
  )
    fail("Use a report name of 1–60 letters, numbers, spaces, hyphens, underscores or parentheses.");
  if (
    !["active", "all"].includes(scope) ||
    typeof group !== "string" ||
    !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(group) ||
    (status !== "" && !choices([status]).length) ||
    (dimensions &&
      (!Object.hasOwn(dimensions.groups, group) || (status !== "" && !dimensions.statuses.includes(status))))
  )
    fail("Choose an available group, status and record scope.");
  if (!validDay(from) || !validDay(to) || (from && to && from > to))
    fail("Enter real dates in YYYY-MM-DD order. The start must be on or before the end.");
  return { name, scope, status, from, to, group };
}
function loadBook(file) {
  // Reject tampered or overly broad metadata rather than sending it to a client.
  // A dimension removed in a later schema stays editable but cannot be run.
  const invalid = () =>
    fail("Check stored reports. The local file is invalid or its permissions are unsafe.");
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return { reports: [], receipts: [] };
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 65536 ||
      (process.platform !== "win32" && stat.mode & 0o077)
    )
      invalid();
    const book = readJSON(file);
    if (
      !Array.isArray(book.reports) ||
      book.reports.length > 24 ||
      !Array.isArray(book.receipts) ||
      book.receipts.length > 64
    )
      invalid();
    const ids = new Set();
    for (const row of book.reports) {
      if (
        typeof row.id !== "string" ||
        !uuid.test(row.id) ||
        ids.has(row.id) ||
        Object.keys(row).length !== 2
      )
        invalid();
      validate(row.definition);
      ids.add(row.id);
    }
    for (const receipt of book.receipts) {
      if (
        Object.keys(receipt).length !== 3 ||
        typeof receipt.id !== "string" ||
        !uuid.test(receipt.id) ||
        typeof receipt.reportId !== "string" ||
        !uuid.test(receipt.reportId) ||
        !["saved", "removed"].includes(receipt.state)
      )
        invalid();
    }
    return { reports: book.reports, receipts: book.receipts };
  } catch {
    invalid();
  }
}
function routeFor({ mod, route }) {
  if (
    !mod ||
    !mod.idField ||
    !mod.base ||
    mod.domain === "iam" ||
    /^(?:users|roles|sessions)$/i.test(mod.name) ||
    /^(?:user|role|session)Id$/.test(mod.idField) ||
    !/^[a-zA-Z][\w/-]{0,126}$/.test(mod.name) ||
    !route?.permission ||
    route.module !== mod.name ||
    route.method !== "GET" ||
    route.path !== mod.base ||
    /[{}]/.test(route.path)
  )
    fail("Choose a readable business collection.");
  return route;
}
async function page(ctx, scope, index, size) {
  ctx.check();
  const response = await ctx.fetch(routeFor(ctx), {
    page: String(index),
    limit: String(size),
    ...(scope === "all" ? { includeArchived: "true" } : {}),
  });
  ctx.check();
  if (response.status !== 200) fail("Cannot verify list access. Check the active account and service.");
  const { data, meta } = response.body || {};
  if (
    !Number.isSafeInteger(meta?.total) ||
    meta.total < 0 ||
    meta.page !== index ||
    !Array.isArray(data) ||
    data.length !== Math.max(0, Math.min(size, meta.total - (index - 1) * size))
  )
    fail("The collection changed or the service returned an incomplete page. Run again.");
  return { data, total: meta.total };
}
function project(item, ctx, def, options) {
  const unavailable = () =>
    fail("A grouping or filter field is missing or unavailable. Choose a different field.");
  const id = item?.[ctx.mod.idField];
  if (typeof id !== "string" || !id || id.length > 200) fail("A record ID is unavailable.");
  const { from, to, status, group } = def;
  let day = "";
  if (group === "month" || from || to) {
    const raw = item.createdAt;
    if (
      typeof raw !== "string" ||
      !/^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(raw) ||
      !validDay(raw.slice(0, 10)) ||
      !Number.isFinite(Date.parse(raw))
    )
      unavailable();
    day = new Date(raw).toISOString().slice(0, 10);
  }
  const value = group === "month" ? day.slice(0, 7) : item[group];
  if (
    (status && !options.get("status").includes(item.status)) ||
    (group !== "month" && (!Object.hasOwn(item, group) || !options.get(group).includes(value)))
  )
    unavailable();
  const matches = !((from && day < from) || (to && day > to) || (status && item.status !== status));
  return { id, day, value, status: status ? item.status : null, matches };
}

async function aggregate(ctx, report, dim) {
  const def = validate(report.definition, dim);
  const records = new Map(),
    groups = new Map();
  let inspected = 0,
    matched = 0;
  for (let index = 1; index === 1 || records.size < inspected; index++) {
    const result = await page(ctx, def.scope, index, pageSize);
    if (result.total > limit)
      fail(
        "More than 500 accessible records in this scope before filters. Choose a smaller collection. No sample was returned.",
      );
    if (index > 1 && inspected !== result.total) fail("The collection changed. Run again.");
    inspected = result.total;
    for (const item of result.data) {
      const projected = project(item, ctx, def, dim.options);
      if (records.has(projected.id))
        fail("A duplicate record was returned. The collection may have changed. Run again.");
      records.set(projected.id, projected);
      if (projected.matches) {
        matched++;
        groups.set(projected.value, (groups.get(projected.value) || 0) + 1);
        if (groups.size > maxGroups) fail("More than 60 groups. Choose a shorter date range.");
      }
    }
  }
  // Fingerprint all projected rows, including excluded IDs. Never persist or
  // return record identifiers, credentials, raw rows or arbitrary field values.
  const snapshot = digest([
    ctx.scope,
    ctx.mod.name,
    report,
    [...records.keys()].sort().map((id) => records.get(id)),
  ]);
  return {
    matched,
    inspected,
    snapshot,
    groups: [...groups.keys()].sort().map((label) => ({ label, count: groups.get(label) })),
  };
}
function exportCsv(mod, def, result) {
  const lines = ["module,scope,status,from_utc,to_utc,group_by,group,records"];
  for (const { label, count } of result.groups) {
    // All values are constrained identifiers, ISO days, allowlisted enum labels
    // or integers. Free-text report names are deliberately excluded.
    lines.push([mod.name, def.scope, def.status, def.from, def.to, def.group, label, count].join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

module.exports = async function reports(ctx, d) {
  const { operation, reportId, id } = d;
  routeFor(ctx);
  const dim = dimensions(ctx.mod);
  const isWrite = operation === "save" || operation === "remove";
  if (!["list", "run", "export", "save", "remove", "status"].includes(operation))
    fail("Choose a report action.");
  const key = digest([ctx.owner, ctx.mod.name]),
    file = path.join(ctx.stateDir, "reports-" + key + ".json");
  const operationKey = digest([file, id]);
  if (isWrite) {
    if (typeof id !== "string" || !uuid.test(id) || active.has(operationKey))
      fail("Check the existing report operation.");
    active.add(operationKey);
  }
  try {
    // Recheck authorization before exposing even saved definitions and receipts.
    const { total: visible } = await page(ctx, "active", 1, 1);
    let total;
    if (operation === "list") ({ total } = await page(ctx, "all", 1, 1));
    ctx.check();
    if (!ctx.owner) fail("Sign in to manage reports.");
    const book = loadBook(file);
    const version = digest(book);
    if (operation === "list") {
      if (visible > total) fail("Collection counts changed. Refresh the report.");
      return {
        active: visible,
        archived: total - visible,
        version,
        reports: book.reports,
        groups: dim.groups,
        statuses: dim.statuses,
      };
    }
    const previous = book.receipts.find((receipt) => receipt.id === id);
    if (operation === "status")
      return previous || { state: active.has(operationKey) ? "running" : "unknown" };
    const report = book.reports.find((row) => row.id === reportId);
    if (!report && !(operation === "save" && reportId === undefined))
      fail("The report is unavailable. Refresh saved reports.");
    if (isWrite) {
      if (d.version !== version || previous)
        fail("The report list changed or this action was applied. Refresh before editing.");
      const result = {
        id,
        state: operation === "remove" ? "removed" : "saved",
        reportId: report?.id || randomUUID(),
      };
      if (operation === "remove") {
        if (d.confirmed !== true) fail("Confirm removal of the selected report.");
        book.reports = book.reports.filter((item) => item !== report);
      } else {
        const definition = validate(d.definition, dim);
        if (!report && book.reports.length >= 24) fail("Keep at most 24 reports per module.");
        if (
          book.reports.some(
            (r) => r !== report && r.definition.name.toLowerCase() === definition.name.toLowerCase(),
          )
        )
          fail("Choose a unique name for this module.");
        if (report) report.definition = definition;
        else book.reports.push({ id: result.reportId, definition });
      }
      book.receipts = [...book.receipts.slice(-63), result];
      ctx.check();
      writeJSON(file, book);
      return {
        ...result,
        version: digest(book),
        report: book.reports.find((row) => row.id === result.reportId),
      };
    }
    const result = await aggregate(ctx, report, dim);
    // Generated list routes expose offset pages, not a shared read transaction.
    // Detect equal-size replacements and edits as well as duplicate IDs by
    // requiring two matching passes when a result spans multiple pages.
    if (result.inspected > pageSize && (await aggregate(ctx, report, dim)).snapshot !== result.snapshot)
      fail("The collection changed between reads. Run again.");
    ctx.check();
    if (digest(loadBook(file)) !== version) fail("Saved reports changed. Refresh before continuing.");
    if (operation === "run") return { ...result, definition: report.definition };
    if (result.snapshot !== d.snapshot)
      fail("The authorized records or scope changed. Run the report again before exporting.");
    return { csv: exportCsv(ctx.mod, report.definition, result) };
  } finally {
    if (isWrite) active.delete(operationKey);
  }
};
