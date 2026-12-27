// Use the same declarative graph compiler and evaluator as generated writes.
// A repair never runs a user-supplied expression or a policy as an operator.
const { isDeepStrictEqual } = require("node:util");
const { UserError } = require("../utils/project");
const compile = require("../utils/formulas");
const { calculate } = require("../templates/core/utils/formulas");
const { valid } = require("../templates/core/utils/fieldValues");
const blocked = () => {
  throw new UserError("Unsafe formula repair requires a custom migration.");
};
const sensitive =
  /password|credential|token|secret|authorization|privatekey|api[_-]?key|otp|passkey|recoverycodes|mfakey|deliverykey|sessioncookie/i;
const guarded = [
  "internal",
  "inputOnly",
  "immutable",
  "mask",
  "classification",
  "readPermission",
  "writePermission",
  "validator",
  "requiredWhen",
  "visibleWhen",
  "mutableWhen",
  "copyOf",
  "parent",
  "scope",
  "assignment",
  "purpose",
];
const protectedField = (f) => f.updatable === false || guarded.some((k) => f[k]);
const publicOutput = (f) =>
  f.computed &&
  !f.computed.virtual &&
  !protectedField(f) &&
  !f.array &&
  !f.unique &&
  f.default === undefined &&
  !f.dynamicDefault &&
  ["decimal", "dateOnly"].includes(f.type);
function supported(spec) {
  return (
    !spec.iam &&
    !spec.parentField &&
    !spec.accessRules?.length &&
    !spec.rules?.length &&
    !spec.privacySubject &&
    !spec.queryPolicy &&
    !spec.lockPublished &&
    !spec.managedStatuses?.length &&
    !Object.keys(spec.statusOwners || {}).length &&
    !spec.scope &&
    !spec.assignment &&
    !spec.purpose
  );
}
function formulaGraph(spec, raw = {}) {
  if (!supported(spec) || !supported(raw)) blocked();
  const fields = new Map(spec.fields.map((f) => [f.name, f]));
  let rules;
  try {
    rules = compile(spec.fields, raw.fields);
  } catch {
    blocked();
  }
  if (!rules.length) blocked();
  for (const { name, args } of rules) {
    if (
      !publicOutput(fields.get(name)) ||
      spec.extraIndexes?.some((i) => i.options?.unique && Object.hasOwn(i.fields, name))
    )
      blocked();
    for (const key of [name, ...args]) {
      const f = fields.get(key);
      if (
        !/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(key) ||
        sensitive.test(key) ||
        protectedField(f) ||
        protectedField(raw.fields?.[key] || {})
      )
        blocked();
    }
  }
  return { fields, rules };
}
function typed(field, value) {
  if (field.array) {
    if (
      !Array.isArray(value) ||
      value.length > 10000 ||
      (field.required && !value.length) ||
      value.length < field.minItems ||
      value.length > field.maxItems ||
      (field.uniqueItems && new Set(value).size !== value.length)
    )
      return false;
    return value.every((v) => typed({ ...field, array: false }, v));
  }
  if (field.type === "integer")
    return Number.isSafeInteger(value) && !(value < field.min || value > field.max);
  if (field.type === "boolean") return typeof value === "boolean";
  if (field.type === "string")
    return typeof value === "string" && !(value.length < field.minLength || value.length > field.maxLength);
  if (field.type === "enum") return field.values.includes(value);
  return valid(field, value);
}
const object = (v) =>
  v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
function formulaPatch({ fields, rules }, row, id, statuses) {
  if (statuses?.length && !statuses.includes(row.status)) blocked();
  const work = Object.create(null);
  const metadata = row.metadata ?? {};
  const versions = metadata.formulaVersions ?? {},
    details = metadata.calculations ?? {};
  if (
    !object(metadata) ||
    ![versions, details].every((v) => object(v) && Object.keys(v).every((name) => fields.get(name)?.computed))
  )
    blocked();
  for (const { args, name, version, op } of rules) {
    if (
      Object.hasOwn(versions, name) &&
      (!Number.isSafeInteger(versions[name]) || versions[name] < 1 || versions[name] > version)
    )
      blocked();
    if (
      Object.hasOwn(details, name) &&
      (!object(details[name]) ||
        !Number.isSafeInteger(details[name].version) ||
        details[name].version < 1 ||
        details[name].version > version ||
        details[name].version !== versions[name])
    )
      blocked();
    if (op === "tierCharge" || details[name]?.ratePolicy !== undefined || details[name]?.op === "tierCharge") {
      // Re-evaluate only under the recorded terms and creation instant. A
      // pre-existing charge without its terms needs an explicit migration.
      if (op !== "tierCharge" || (row[name] != null && !details[name]?.ratePolicy)) blocked();
      work.createdAt = row.createdAt;
      work.metadata = { formulaVersions: versions, calculations: details };
    }
    for (const key of args) {
      const dep = fields.get(key);
      if (dep.computed) continue;
      if (!Object.hasOwn(row, key) || !typed(dep, row[key])) blocked();
      work[key] = row[key];
    }
  }
  calculate(work, rules, Error);
  const patch = Object.create(null),
    rows = [];
  for (const { name } of rules) {
    const version = work.metadata.formulaVersions[name];
    const next = work[name],
      f = fields.get(name);
    if (!typed(f, next)) blocked();
    if (
      row[name] === next &&
      versions[name] === version &&
      isDeepStrictEqual(details[name], work.metadata.calculations[name])
    )
      continue;
    if (row.isArchived || row.status === "archived") blocked();
    patch[name] = next;
    rows.push({
      id,
      field: name,
      type: f.type,
      action: "Recalculate",
      reason: "Formula v" + version,
      value: next,
    });
  }
  if (rows.length) patch.metadata = { ...metadata, ...work.metadata };
  return { patch, rows };
}
module.exports = { formulaGraph, formulaPatch, publicOutput };
