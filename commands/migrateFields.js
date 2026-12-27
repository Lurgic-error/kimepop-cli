const { formulaGraph, formulaPatch } = require("./fieldFormulas");
const fs = require("node:fs");
const { csvInput, corrections } = require("./fieldCsv");
const { randomUUID } = require("node:crypto");
const { UserError } = require("../utils/project");
const { withStore } = require("./backfillNumbers");
const { numberKey } = require("../templates/core/utils/numbering");

function problem(f, v) {
  if (v == null || (f.required && v === "")) return f.required ? "Required" : "";
  switch (f.type) {
    case "string":
    case "text":
      if (typeof v !== "string") return "Expected text";
      if (v.trim().length < f.minLength) return "Minimum length " + f.minLength;
      if (v.length > f.maxLength) return "Maximum length " + f.maxLength;
      if (f.pattern && !new RegExp(f.pattern).test(v)) return "Pattern mismatch";
      break;
    case "integer":
    case "number":
      if (!Number.isFinite(v) || (f.type === "integer" && !Number.isSafeInteger(v)))
        return "Expected " + f.type;
      if (v < f.min) return "Minimum " + f.min;
      if (v > f.max) return "Maximum " + f.max;
      break;
    case "boolean":
      if (typeof v !== "boolean") return "Expected true or false";
      break;
    case "enum":
      if (!f.values.includes(v)) return "Choose " + f.values.join(", ");
      break;
  }
  return "";
}
function supported(f) {
  return (
    ["string", "text", "integer", "number", "boolean", "enum"].includes(f.type) &&
    ![
      "array",
      "internal",
      "immutable",
      "inputOnly",
      "parent",
      "copyOf",
      "mask",
      "classification",
      "readPermission",
      "writePermission",
      "validator",
      "computed",
      "requiredWhen",
      "visibleWhen",
      "mutableWhen",
    ].some((k) => f[k])
  );
}

function changesExisting(rule) {
  return rule && (Object.hasOwn(rule, "match") || Object.hasOwn(rule, "transform"));
}

function validRule(rule, fields) {
  const field = fields.find((f) => f.name === rule.field);
  if (!field) return false;
  const count = Object.keys(rule).length;
  if (!changesExisting(rule))
    return (
      count === 2 &&
      (rule.value != null || (rule.from !== rule.field && fields.some((f) => f.name === rule.from)))
    );
  if (field.updatable === false) return false;
  if (Object.hasOwn(rule, "transform"))
    return count === 2 && rule.transform === "trim" && ["text", "string"].includes(field.type);
  const kind = ["integer", "number"].includes(field.type)
    ? "number"
    : field.type === "boolean"
      ? "boolean"
      : "string";
  return count === 3 && typeof rule.match === kind && rule.value != null && !problem(field, rule.value);
}

function replacement(rule, value) {
  if (!changesExisting(rule)) return;
  if (rule.transform === "trim") {
    if (typeof value !== "string") return;
    const space = " \t\n\r";
    let start = 0,
      end = value.length;
    while (start < end && space.includes(value[start])) start++;
    while (end > start && space.includes(value[end - 1])) end--;
    const next = value.slice(start, end);
    if (next !== value) return { action: "Trim", next };
  } else if (value === rule.match && value !== rule.value) return { action: "Replace", next: rule.value };
}

async function review(store, context, approve, actor, values, batch, formulas = false) {
  const { spec, identity, target, driver, database } = context;
  if (
    /^iam$/i.test(spec.domain) ||
    /^(?:users?|roles?|permissions?|sessions?|accounts?|credentials?|auth)$/i.test(target) ||
    spec.fields.some((f) => f.copyOf || (f.computed && !formulas) || f.numbering || f.type === "encrypted")
  )
    throw new UserError("Dependent or protected modules require a custom migration.");
  if (formulas && (values.length || batch)) throw new UserError("Recalculate formulas separately from corrections.");
  const graph = formulas ? formulaGraph(spec, context.raw) : null;
  const plan = {
    ...(formulas ? {format:"formulas"} : {}),
    target,
    driver,
    database,
    changes: 0,
    skipped: 0,
    applied: 0,
    issues: [],
    rows: [],
    approval: "",
  };
  const schemaRevision = formulas && store.formulaScope ? await store.formulaScope() : null;
  const records = await store.records();
  if (records.length > 10000)
    throw new UserError("More than 10,000 records. Use a reviewed offline migration.");
  const changes = [],
    unique = new Set(),
    ids = new Set(),
    fixes = new Map(),
    fills = new Map();
  const fields = spec.fields.filter(supported);
  const indexes = (spec.extraIndexes || []).filter((i) => i.options?.unique);
  if (indexes.length > 32) throw new UserError("More than 32 unique indexes require a custom migration.");
  const combinations = indexes.map((index) => {
    const columns = Object.keys(index.fields || {});
    if (
      !columns.length ||
      columns.length > 8 ||
      Object.keys(index.options).some((k) => k !== "unique") ||
      columns.some((k) => ![1, -1].includes(index.fields[k]) || !fields.some((f) => f.name === k))
    )
      throw new UserError("Extended or protected indexes require a custom migration.");
    return { columns, seen: new Set() };
  });
  if (batch) {
    values = corrections(batch, plan, context, records, fields, problem);
    if (batch.template) return plan;
    plan.format = "csv";
  }
  const transforming = values.some(changesExisting);
  for (const item of values) {
    if (item && !Object.hasOwn(item, "id")) {
      if (fills.has(item.field) || !validRule(item, fields))
        throw new UserError(
          "Choose one supported source or constant per field, or a valid replacement on a mutable field.",
        );
      fills.set(item.field, item);
      continue;
    }
    if (
      !item ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      typeof item.field !== "string" ||
      item.value == null ||
      Object.keys(item).length !== 3
    )
      throw new UserError("Expected {id,field,value} corrections.");
    const key = JSON.stringify([item.id, item.field]);
    if (fixes.has(key)) plan.issues.push("Duplicate correction.");
    fixes.set(key, item.value);
  }

  for (const { row, key } of records) {
    const id = row[spec.naming.idField];
    if (
      typeof id !== "string" ||
      !id.trim() || (formulas && !/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) ||
      ids.has(id) ||
      !Number.isSafeInteger(row.version) ||
      row.version < 1 ||
      row.version >= Number.MAX_SAFE_INTEGER
    )
      throw new UserError("Invalid record identity or version.");
    ids.add(id);
    const patch = Object.create(null);
    if (graph) {
      try {
        const repair = formulaPatch(graph,row,id,spec.statuses);
        Object.assign(patch, repair.patch);
        plan.rows.push(...repair.rows);
      } catch {
        plan.issues.push(id+" · check formula inputs, version and archive state");
      }
      if(plan.rows.length>10000) throw new UserError("More than 10,000 results require an offline migration.");
    }
    for (const f of fields) {
      const field = f.name;
      let v = row[field];
      const invalid = problem(f, v);
      const pair = JSON.stringify([id, field]);
      const rule = fills.get(field);
      const change = !fixes.has(pair) && replacement(rule, v);
      const fill = changesExisting(rule) ? null : rule;
      const candidate = invalid || change ||
        (!Object.hasOwn(row, field) && (fill || (!transforming && f.default != null) || fixes.has(pair)));
      if (!formulas && candidate && (!batch || fixes.has(pair))) {
        const missing = !fixes.has(pair) && !Object.hasOwn(row, field);
        const useDefault = missing && !fill && !transforming && f.default != null;
        const copy = missing && fill?.from;
        let next = change
          ? change.next
          : copy
            ? row[copy]
            : missing && fill
              ? fill.value
              : useDefault
                ? f.default
                : fixes.get(pair);
        fixes.delete(pair);
        const item = {
          id,
          field,
          type: f.type,
          reason: change ? "Matching value" : invalid || "Missing",
          action: change
            ? change.action
            : copy
              ? "Copy from " + copy
              : missing && fill
                ? "Fill"
                : useDefault
                  ? "Default"
                  : "Correct",
        };
        if (typeof next === "string") {
          if (f.trim) next = next.trim();
          if (f.lowercase) next = next.toLowerCase();
        }
        if (!(change && next === v && !invalid)) {
          if (row.isArchived || row.status === "archived") {
            item.action = "Blocked";
            plan.issues.push(id + " · archived record");
          } else if (next == null || problem(f, next)) {
            item.action = "Correct";
            plan.issues.push(id + " · check " + field);
          } else {
            patch[field] = v = next;
            if (!copy && change?.action !== "Trim") item.value = next;
          }
          plan.rows.push(item);
        }
      }
      if (f.unique && v != null) {
        const k = JSON.stringify([field, v]);
        if (unique.has(k)) plan.issues.push(batch ? "CSV conflicts with a unique field." : id + " · duplicate " + field);
        unique.add(k);
      }
    }
    for (const { columns, seen } of combinations) {
      // Non-sparse document indexes treat missing and null as the same value.
      const k = numberKey(columns.map((name) => patch[name] ?? row[name] ?? null));
      if (seen.has(k)) plan.issues.push(batch ? "CSV conflicts with a unique combination." : id + " · duplicate combination " + columns.join(", "));
      seen.add(k);
    }
    if (Object.keys(patch).length) changes.push({ id, key, row, patch });
  }
  if (fixes.size) plan.issues.push("Unknown, protected or already valid correction target.");
  plan.changes = changes.length;
  plan.skipped = records.length - changes.length;
  if (plan.changes && !plan.issues.length)
    plan.approval = numberKey([
      identity,
      spec.fields,
      ...(formulas ? [spec.statuses, spec.permissions, graph.rules, schemaRevision] : []),
      indexes,
      fields.map((f) => String(f.pattern)),
      records,
      values,
      plan,
    ]);
  if (!approve) return plan;
  if (plan.approval !== approve) throw new UserError("Blocked or changed since review. Preview again.");
  const now = new Date();
  for (const { id, key, row, patch } of changes) {
    const version = row.version + 1;
    await store.save(key, row, { ...patch, version, lastModifiedBy: { userId: actor }, lastModifiedAt: now });
    await store.audit({
      auditId: randomUUID(),
      actor: { userId: actor },
      action: "SCHEMA_BACKFILL",
      entityType: target,
      entityId: id,
      reason: (formulas ? "Reviewed formula recalculation · " : "Reviewed fields · ") +
        Object.keys(patch).filter(k=>k!=="metadata").join(", "),
      correlationId: approve,
      occurredAt: now,
      createdAt: now,
      lastModifiedAt: now,
    });
  }
  plan.applied = changes.length;
  plan.approval = "";
  return plan;
}
module.exports = async function migrateFields(target, options) {
  if (options.recalculate && (options.values !== undefined || options.csv !== undefined || options.csvTemplate))
    throw new UserError("Recalculate formulas separately from corrections.");
  const batch = csvInput(options);
  let values = [],
    plan;
  if (options.values !== undefined) {
    try {
      const raw = fs.readFileSync(options.values === "-" ? 0 : options.values);
      if (raw.length > 1 << 20) throw Error();
      values = JSON.parse(raw);
      if (!Array.isArray(values)) throw Error();
    } catch {
      throw new UserError("Expected a JSON array of {id,field,value} corrections up to 1 MiB.");
    }
  }
  try {
    plan = await withStore(target, options, (...args) => review(...args, values, batch, options.recalculate));
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(
      "Cannot verify migration. Check dependencies, connection and permissions. Preview again.",
    );
  }
  if (options.json) return console.log(JSON.stringify(plan));
  if (batch?.template) return process.stdout.write(plan.template);
  console.log(
    plan.driver,
    JSON.stringify(plan.database),
    target,
    plan.changes,
    "changes,",
    plan.skipped,
    "unchanged,",
    plan.applied,
    "applied",
  );
  console.table(plan.rows);
  for (const issue of plan.issues) console.log("Blocked", JSON.stringify(issue));
  if (plan.issues.length && options.recalculate) throw new UserError("Resolve formula issues and preview again.");
  if (plan.issues.length && batch) throw new UserError("Check the CSV values and preview again.");
  if (plan.issues.length)
    throw new UserError(
      "Preview again with --values FILE containing a JSON array of {id,field,value} corrections.",
    );
  if (plan.approval)
    console.log(
      "Back up and pause writes. Set KIMEPOP_MIGRATION_ACTOR and repeat this command with --approve",
      plan.approval,
    );
};
module.exports.review = review;
