import fieldValues from "../../templates/core/utils/fieldValues.js";

// The same contract drives controls, design imports and the Node CLI.
export const generatedDefaults = { date: "now", timestamp: "now", dateOnly: "today", uuid: "uuid" };
export const defaultLabels = { now: "Current time (UTC)", today: "Current date (UTC)", uuid: "Random UUID" };
export const patterns = {
  "": "Any text",
  "^[A-Z0-9_-]+$": "Uppercase code",
  "^[a-z0-9_-]+$": "Lowercase slug",
  "^[0-9]+$": "Digits only",
  "^[A-Za-z]+$": "Letters only",
  "^[A-Za-z0-9]+$": "Letters and digits",
};
export const typedDefaults = [
  "decimal",
  "percentage",
  "quantity",
  "money",
  "currency",
  "country",
  "duration",
  "timeOnly",
  "timestamp",
  "dateOnly",
  "uuid",
  "ulid",
  "bigInteger",
  "phone",
  "url",
];
const isExact = (f) => ["decimal", "percentage", "quantity", "money"].includes(f.type);
function exactField(f, o) {
  const [precision, scale] = f.arg?.split(",").map(Number) || [f.precision, f.scale ?? 0];
  if (
    !Number.isInteger(precision) ||
    !Number.isInteger(scale) ||
    precision < 1 ||
    precision > 38 ||
    scale < 0 ||
    scale >= precision
  )
    throw Error("Set precision and scale before configuring decimal values.");
  return { type: f.type, precision, scale, minExact: o.minExact, maxExact: o.maxExact };
}
const seriesKeys = new Set(["format", "width", "start", "fiscalMonth", "scope"]);
const referenceKey = (value) => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(value);

// The generators both compare the same field on each side. Only ordinary
// single-ID links to the same local module can act as the shared parent.
export function sharedParents(source, target, field) {
  const single = f => f.type === "ref" && !f.array && f.arg && f.name && f.name !== field.name;
  const partners = new Map((target?.fields || []).filter(single).map(f => [f.name, f.arg]));
  return source.fields.filter(f => single(f) && partners.get(f.name) === f.arg).map(f => f.name);
}

export function checkReferenceRequirements(source, target, field) {
  const { status, within } = field.options || {};
  const missing = status?.filter(name => !target?.statuses.includes(name));
  if (missing?.length)
    throw Object.assign(Error("Remove unavailable statuses or change the related module. Unavailable statuses include " + missing.join(", ") + "."), { requirement: "status" });
  if (within && !sharedParents(source, target, field).includes(within))
    throw Object.assign(Error("Choose a matching field. Both modules need a single " + within + " link to the same module."), { requirement: "within" });
}
export const scopeError = "Choose a public, required, create-only string or enum for the numbering scope.";
// Both generators resolve references after applying every field's options.
// A scope is stronger than a generic PATCH restriction. Business actions
// must also preserve its value for the lifetime of the number register.
function scopeCode(value) {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}
function scopeField(f) {
  if (
    !f ||
    f.array ||
    !f.required ||
    !["string", "enum"].includes(f.type) ||
    f.internal ||
    f.inputOnly ||
    f.parent ||
    f.mask ||
    f.classification ||
    f.readPermission ||
    f.writePermission ||
    f.visibleWhen ||
    f.computed ||
    f.copyOf ||
    !(f.immutable || f.updatable === false) ||
    f.minLength > 64 ||
    (f.default !== undefined && !scopeCode(f.default))
  )
    return false;
  if (f.type === "string") return true;
  const entries = f.values ?? f.arg?.split(",");
  return Array.isArray(entries) && !!entries.length && entries.every(scopeCode);
}
export function scopeChoices(m) {
  return m.fields.filter(
    (f) =>
      f.options?.updatable === false &&
      scopeField({ ...f, updatable: false, minLength: f.options.minLength, default: f.options.default }) &&
      !m.lockedIndexes?.includes(f.name) &&
      !m.behavior?.computed?.[f.name],
  );
}
export function lockScopes(fields) {
  for (const f of Object.values(fields)) {
    if (f.type !== "sequence" || !f.numbering?.scope) continue;
    const key = f.numbering.scope;
    if (!Object.hasOwn(fields, key) || !scopeField(fields[key])) throw Error(scopeError);
    if (!fields[key].immutable) fields[key] = { ...fields[key], immutable: true };
  }
}
export const conditionKinds = ["requiredWhen", "visibleWhen", "mutableWhen"];
export const hasConditions = (f) => conditionKinds.some((key) => Object.hasOwn(f.options || f, key));
export const conditionShape = (clause) =>
  clause &&
  typeof clause === "object" &&
  !Array.isArray(clause) &&
  Object.keys(clause).length > 0 &&
  Object.keys(clause).length <= 4 &&
  Object.entries(clause).every(
    ([name, value]) =>
      referenceKey(name) && !(name in Object.prototype) && (typeof value === "boolean" || referenceKey(value)),
  );
const conditionTypes = [
  "string",
  "text",
  "email",
  "phone",
  "number",
  "integer",
  "decimal",
  "percentage",
  "boolean",
  "enum",
];
const conditionalField = (f) =>
  !f.array &&
  !f.internal &&
  !f.inputOnly &&
  !f.parent &&
  !f.classification &&
  !f.readPermission &&
  !f.writePermission &&
  !f.mask &&
  !f.copyOf &&
  !f.computed &&
  !f.externalContract &&
  !f.immutable &&
  conditionTypes.includes(f.type || "string");

export function conditionSources(m, f) {
  return m.fields.filter(
    (other) =>
      other.name &&
      other.name !== f.name &&
      conditionalField(other) &&
      ["enum", "boolean"].includes(other.type) &&
      !other.visibleWhen &&
      !other.options?.visibleWhen &&
      !m.lockedIndexes?.includes(other.name) &&
      !m.behavior?.computed?.[other.name],
  );
}

// Both generators use exactly these literal equality tests. The compact
// editor never evaluates code, accepts free text or reads a private fact.
export function checkConditions(f, m, nested = false) {
  const o = f.options || f;
  for (const key of conditionKinds) {
    if (!Object.hasOwn(o, key)) continue;
    const fail = (message) => {
      throw Object.assign(Error(message), { condition: key });
    };
    if (nested || !conditionalField(f) || m?.behavior?.computed?.[f.name])
      fail("Use field conditions on a public, top-level scalar field.");
    if (key === "requiredWhen" && f.required) fail("Clear Required before adding a conditional requirement.");
    if (key === "mutableWhen" && o.updatable === false) fail("Allow edits before adding a change condition.");
    if (
      key === "visibleWhen" &&
      (f.required ||
        o.index ||
        o.unique ||
        o.searchable ||
        o.filterable ||
        o.default !== undefined ||
        o.dynamicDefault !== undefined ||
        o.inList === false)
    )
      fail("A visibility condition needs an optional field without indexes, search or a default.");
    const rule = o[key];
    if (!conditionShape(rule)) fail("Choose one to four conditions using boolean or enum values.");
    const sources = m && conditionSources(m, f);
    for (const [name, value] of Object.entries(rule)) {
      if (!sources) continue;
      const dep = sources.find((other) => other.name === name);
      if (
        !dep ||
        (dep.type === "boolean"
          ? typeof value !== "boolean"
          : !(dep.values || dep.arg?.split(",") || []).includes(value))
      )
        fail("Update the condition on " + f.name + ". Choose a public boolean or enum and a matching value.");
    }
  }
}

export function controls(f, nested = false) {
  const text = ["string", "text"].includes(f.type);
  const numeric = ["integer", "number"].includes(f.type);
  const scalar =
    text || numeric || ["boolean", "enum", "email", "date", "ref", "uuid", "phone", "url"].includes(f.type);
  return {
    requiredWhen: !nested && conditionalField(f),
    visibleWhen: !nested && conditionalField(f),
    mutableWhen: !nested && conditionalField(f),
    description: true,
    pattern: text,
    onDelete: f.type === "ref" && !nested,
    onArchive: f.type === "ref" && !nested,
    authorizeLink: f.type === "ref" && !nested,
    status: f.type === "ref" && !nested,
    within: f.type === "ref" && !nested,
    hierarchyDepth: f.type === "ref" && !nested,
    format: f.type === "sequence",
    start: f.type === "sequence",
    width: f.type === "sequence",
    fiscalMonth: f.type === "sequence",
    scope: f.type === "sequence" && !nested,
    minLength: text,
    maxLength: text,
    minExact: isExact(f),
    maxExact: isExact(f),
    min: numeric,
    max: numeric,
    dynamicDefault: !nested && !f.array && Object.hasOwn(generatedDefaults, f.type),
    default:
      !nested &&
      !f.array &&
      (text || numeric || typedDefaults.includes(f.type) || ["boolean", "enum"].includes(f.type)),
    unique: !nested && !f.array && scalar,
    index: !nested && !f.array && scalar,
    updatable: !nested && scalar,
  };
}

export function validateOptions(f, nested = false) {
  const o = f.options;
  if (o === undefined) return;
  if (!o || typeof o !== "object" || Array.isArray(o)) throw Error("Check the field settings.");
  const allowed = controls(f, nested);
  if (hasConditions(f)) checkConditions(f, null, nested);
  const validNumber = (n) =>
    Number.isFinite(n) &&
    Math.abs(n) <= Number.MAX_SAFE_INTEGER &&
    (f.type !== "integer" || Number.isInteger(n));
  const validText = (s) =>
    typeof s === "string" && s.length <= 512 && !!s.trim() && !s.includes("*/") && !s.includes("\0");
  for (const [k, v] of Object.entries(o)) {
    if (!Object.hasOwn(allowed, k) || !allowed[k]) throw Error("This field does not support " + k + ".");
    switch (k) {
      case "authorizeLink":
        if (v !== true || !f.required || f.array || o.updatable !== false ||
            o.onArchive !== "restrict" || o.onDelete === "allow" || o.unique ||
            o.hierarchyDepth !== undefined || o.within || o.status)
          throw Error("A link field needs one required, create-only reference with restricted archive and deletion.");
        break;
      case "requiredWhen":
      case "visibleWhen":
      case "mutableWhen":
        break;
      case "unique":
      case "index":
      case "updatable":
        if (v !== (k !== "updatable")) throw Error("Check the field switches.");
        break;
      case "dynamicDefault":
        if (v !== generatedDefaults[f.type] || (o.unique && v !== "uuid"))
          throw Error("Choose a matching default. Only random UUIDs can be unique.");
        break;
      case "pattern":
        if (!v || !Object.hasOwn(patterns, v)) throw Error("Choose a validation pattern.");
        break;
      case "onDelete":
      case "onArchive":
        if (!["allow", "restrict"].includes(v)) throw Error("Choose a relationship policy.");
        break;
      case "status":
        if (!Array.isArray(v) || !v.length || !v.every(referenceKey) || new Set(v).size !== v.length || v.join(",").length > 1024)
          throw Error("Choose distinct allowed statuses.");
        break;
      case "within":
        if (!referenceKey(v) || v === f.name) throw Error("Choose another single reference as the matching field.");
        break;
      case "hierarchyDepth":
        if (!Number.isInteger(v) || v < 0 || v > 64)
          throw Error("Use a whole hierarchy depth from 1 to 64 or leave it blank.");
        if (v && (f.required || f.array || o.onDelete === "allow"))
          throw Error("A hierarchy needs one optional parent with restricted deletion.");
        if (v && (o.status || o.within))
          throw Error("Clear the hierarchy depth or remove the status and matching field requirements.");
        break;
      case "scope":
        if (typeof v !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(v)) throw Error(scopeError);
        break;
      case "format":
        if (
          !validText(v) ||
          v.length > 180 ||
          /[\x00-\x1f]/.test(v) ||
          !/^[^{}]*\{number\}[^{}]*$/.test(v.replace(/\{(year|month|fiscalYear|scope)\}/g, ""))
        )
          throw Error("Include {number} exactly once and use only supported date or scope tokens.");
        break;
      case "width":
      case "start":
      case "fiscalMonth":
        if (
          !Number.isSafeInteger(v) ||
          v < 1 ||
          v > (k === "width" ? 18 : k === "fiscalMonth" ? 12 : Number.MAX_SAFE_INTEGER)
        )
          throw Error("Use positive integers, up to 18 digits and a month from 1 to 12.");
        break;
      case "description":
        if (!validText(v)) throw Error("Use a short description without comment delimiters.");
        break;
      case "minLength":
      case "maxLength":
        if (!Number.isInteger(v) || v < (k === "minLength" ? 0 : 1) || v > 65535)
          throw Error("Use whole lengths up to 65,535. Maximum length must be positive.");
        break;
      case "minExact":
      case "maxExact": {
        const field = exactField(f, {});
        field.type = f.type === "percentage" ? "percentage" : "decimal";
        if (!fieldValues.valid(field, v))
          throw Error(
            "Use an exact bound with " +
              field.scale +
              " decimal places" +
              (f.type === "percentage" ? " between 0 and 100" : "") +
              ".",
          );
        break;
      }
      case "min":
      case "max":
        if (!validNumber(v))
          throw Error("Enter valid " + (f.type === "integer" ? "whole " : "") + "numbers.");
        break;
    }
  }
  if (f.type === "sequence" && !!o.scope !== !!o.format?.includes("{scope}"))
    throw Error("Include {scope} in the format and choose its scope field together.");
  if (o.min > o.max || o.minLength > o.maxLength) throw Error("Minimum cannot exceed maximum.");
  if (
    o.minExact !== undefined &&
    o.maxExact !== undefined &&
    BigInt(o.minExact.replace(".", "")) > BigInt(o.maxExact.replace(".", ""))
  )
    throw Error("Minimum cannot exceed maximum.");
  const v = o.default;
  if (v === undefined) return;
  if (o.unique) throw Error("Remove the default before making this field unique.");
  if (o.dynamicDefault) throw Error("Choose either a fixed default or a generated value.");
  if (typedDefaults.includes(f.type)) {
    const field = isExact(f) ? exactField(f, o) : f;
    const clean = (value) => validText(value) && value.trim() === value && !/[\x00-\x1f]/.test(value);
    if (
      !(["money", "quantity"].includes(f.type)
        ? v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every(clean)
        : clean(v)) ||
      !fieldValues.valid(field, v)
    )
      throw Error("Enter a valid " + f.type + " default within the field limits.");
    return;
  }
  const valid =
    f.type === "boolean"
      ? typeof v === "boolean"
      : f.type === "enum"
        ? typeof v === "string" && (f.values || f.arg.split(",")).includes(v)
        : allowed.min
          ? validNumber(v) && !(v < o.min || v > o.max)
          : validText(v) && v === v.trim() && !(Array.from(v).length < o.minLength || Array.from(v).length > o.maxLength);
  if (o.pattern && !new RegExp(o.pattern).test(v)) throw Error("The default must match the validator.");
  if (!valid) throw Error("Choose a default that matches the type and limits. Remove surrounding spaces.");
}

export function applyOptions(fields, raw) {
  if (Buffer.byteLength(raw) > 32768) throw Error("Field options exceed 32 KB.");
  const options = JSON.parse(raw);
  if (!options || typeof options !== "object" || Array.isArray(options))
    throw Error("Expected a field options object.");
  for (const [path, rules] of Object.entries(options)) {
    let f;
    for (const name of path.split(".")) {
      const scope = f ? f.properties : fields;
      if (!scope || !Object.hasOwn(scope, name)) throw Error("Unknown field in options.");
      f = scope[name];
    }
    if (f.parent) throw Error("Parent relationships are managed automatically.");
    validateOptions({ ...f, options: rules }, path.includes("."));
    for (const [key, value] of Object.entries(rules)) {
      if (seriesKeys.has(key)) (f.numbering ??= { format: "{number}", start: 1 })[key] = value;
      else f[key] = value;
    }
  }
  const rows = Object.entries(fields).map(([name,f]) => ({...f,name}));
  for (const row of rows) if (hasConditions(row)) checkConditions(row, {fields:rows});
  lockScopes(fields);
}
