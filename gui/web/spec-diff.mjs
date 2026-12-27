// Offline declaration comparison, matching internal/scaffold/spec_diff.go.
// No paths, literal values or user-defined property names enter diagnostics.
import { readComparisonJSON } from "./api-diff.mjs";

export const baselineBytes = 1024 * 1024;
const encode = new TextEncoder();
const invalid =
  "Choose one complete module specification in UTF-8 JSON with valid names, field types and unique keys.";
const tooLarge = "Choose one module specification up to 1 MiB and 64 levels of JSON nesting.";
const mismatch = "The baseline must describe the selected module.";
const set = (text) => new Set(text.trim().split(/\s+/));
const types = set(
  "string text email decimal money quantity percentage currency bigInteger uuid ulid dateOnly timeOnly timestamp duration dateRange phone url country address coordinates localizedText geometry file image document polymorphicRef richText secret encrypted object sequence number integer boolean date enum objectId json attachment actor ref",
);
const moduleKeys = set(
  "name singular plural domain basePath description fields display statuses initialStatus transitions workflowPolicy managedStatuses actions permissions bulk customActions contextPolicy privacySubject auditTrail auditReads accessRules jsonPatch queryPolicy idempotencySeconds requireVersion replicaReads relations partitions materializedSummary scenarios ruleLibrary recordScope softDelete release schedule portal existingTable storage columns validators validateCreate rules lockPublished files exportFields unarchive businessContext indexes",
);
const fieldKeys = set(
  "type required array unique index updatable values min max minLength maxLength pattern dynamicDefault default description example to parent status onDelete onArchive exactMatch classification readPermission writePermission mask externalContract oneToOne authorizeLink hierarchyDepth validator targets computed numbering currencies units minExact maxExact minItems maxItems uniqueItems properties requiredWhen visibleWhen mutableWhen precision scale immutable internal inputOnly trim lowercase searchable filterable inList ref within copy mode check",
);
const flags = set(
  "required array unique index parent exactMatch oneToOne authorizeLink uniqueItems immutable internal inputOnly lowercase searchable",
);
const switches = set("updatable trim filterable inList check");
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const identifier = (value) =>
  typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]*$/.test(value) && !Object.hasOwn(Object.prototype, value);
const empty = (value) => !value || !Object.keys(value).length;
function ensure(test, message = invalid) {
  if (!test) throw Error(message);
}

function document(input) {
  if (typeof input === "string")
    ensure(input.length <= baselineBytes && encode.encode(input).length <= baselineBytes, tooLarge);
  let spec;
  try {
    spec = readComparisonJSON(input);
  } catch {
    throw Error(invalid);
  }
  ensure(object(spec) && identifier(spec.name) && object(spec.fields));
  if (typeof input !== "string") ensure(encode.encode(JSON.stringify(spec)).length <= baselineBytes, tooLarge);
  // Ambiguous keys, unsafe numeric comparisons, executable accessors and
  // import directives must never produce a reassuring empty diff.
  function check(value, level) {
    if (typeof value === "number") ensure(!Number.isInteger(value) || Number.isSafeInteger(value));
    if (value === null || typeof value !== "object") return;
    ensure(level < 64, tooLarge);
    for (const key of Object.keys(value)) {
      ensure(!["__proto__", "constructor", "prototype"].includes(key));
      check(value[key], level + 1);
    }
  }
  check(spec, 0);
  ensure(Object.keys(spec).every((k) => moduleKeys.has(k)));
  return spec;
}

function split(body) {
  const parts = [];
  let start = 0,
    level = 0;
  for (let i = 0; i <= body.length; i++) {
    if (body[i] === "(") level++;
    if (body[i] === ")") ensure(--level >= 0);
    if (i === body.length || (body[i] === "," && !level)) {
      const part = body.slice(start, i).trim();
      ensure(part);
      parts.push(part);
      start = i + 1;
    }
  }
  ensure(level === 0);
  return parts;
}

// Field shorthand is data. Never load project extensions or execute specs.
function shorthand(raw) {
  const match = /^([A-Za-z]+)(?:\((.*)\))?(\[\])?(!)?$/.exec(raw);
  ensure(match);
  const [, type, body, array, required] = match;
  const f = { type, ...(array && { array: true }), ...(required && { required: true }) };
  const args = body ? split(body) : [];
  ensure(type === "object" || !body?.match(/[()]/));
  if (type === "object") {
    f.properties = {};
    for (const property of args) {
      const colon = property.indexOf(":"),
        name = property.slice(0, colon).trim();
      ensure(colon > 0 && identifier(name) && !Object.hasOwn(f.properties, name));
      f.properties[name] = property.slice(colon + 1).trim();
    }
  } else if (type === "enum") f.values = args;
  else if (type === "polymorphicRef") f.targets = args;
  else if (type === "ref" || type === "objectId") {
    ensure(args.length <= 1);
    if (args.length) f[type === "ref" ? "to" : "ref"] = args[0];
  } else if (["money", "quantity", "decimal", "percentage"].includes(type)) {
    ensure(args.length === 2 && args.every((n) => /^\d+$/.test(n)));
    [f.precision, f.scale] = args.map(Number);
  } else if (type === "sequence") {
    f.numbering = { start: 1, format: "{number}" };
    for (const arg of args) {
      const option = /^(gapless)$|^(reserveUntil|voidOn):([A-Za-z][A-Za-z0-9_]*)$/.exec(arg);
      ensure(option && !Object.hasOwn(f.numbering, option[1] || option[2]));
      f.numbering[option[1] || option[2]] = option[3] || true;
    }
  } else ensure(args.length === 0);
  return f;
}

function fields(input, depth = 0) {
  ensure(depth <= 8 && object(input));
  const result = {};
  for (const [key, raw] of Object.entries(input)) {
    ensure(identifier(key) && (typeof raw === "string" || object(raw)));
    const field = typeof raw === "string" ? shorthand(raw) : { type: "string", ...raw };
    ensure(types.has(field.type));
    for (const [k, value] of Object.entries(field)) {
      ensure(fieldKeys.has(k));
      if (flags.has(k) || switches.has(k)) {
        ensure(typeof value === "boolean");
        if (flags.has(k) && !value) delete field[k];
      }
      if (["requiredWhen", "visibleWhen", "mutableWhen", "computed"].includes(k))
        ensure(object(value) && !empty(value));
    }
    if (field.type === "object") {
      ensure(!empty(field.properties));
      field.properties = fields(field.properties, depth + 1);
    } else ensure(field.properties === undefined);
    if (field.type === "ref") ensure(typeof field.to === "string" && field.to.length);
    if (field.type === "enum")
      ensure(
        Array.isArray(field.values) && field.values.length && field.values.every((s) => typeof s === "string"),
      );
    if (["decimal", "money", "quantity", "percentage"].includes(field.type)) {
      ensure(
        Number.isSafeInteger(field.precision) &&
          field.precision > 0 &&
          Number.isSafeInteger(field.scale ?? 0) &&
          (field.scale ?? 0) >= 0 &&
          (field.scale ?? 0) <= field.precision,
      );
      if (!field.scale) delete field.scale;
    }
    result[key] = field;
  }
  return result;
}

function normalize(doc) {
  const { fields: raw, ...properties } = doc;
  const items = fields(raw);
  if (properties.indexes !== undefined) {
    ensure(Array.isArray(properties.indexes));
    // Index prefixes are ordered in both compilers. Keep settings as maps,
    // but compare the declared columns and their directions in sequence.
    properties.indexes = properties.indexes.map((index) => {
      ensure(object(index) && object(index.fields) && !empty(index.fields));
      const columns = Object.entries(index.fields);
      ensure(columns.every(([, direction]) => [1, -1, "text"].includes(direction)));
      ensure(index.options === undefined || object(index.options));
      return { options: {}, ...index, fields: columns };
    });
  }
  if (typeof properties.display === "string") properties.display = [properties.display];
  if (properties.display !== undefined)
    ensure(Array.isArray(properties.display) && properties.display.every(identifier));
  if (!properties.display?.length) {
    delete properties.display;
    const first = Object.keys(items).find((key) => {
      const f = items[key];
      return (
        f.required &&
        !f.parent &&
        !f.inputOnly &&
        !f.internal &&
        !f.array &&
        !f.classification &&
        !f.visibleWhen &&
        ["string", "text", "email"].includes(f.type)
      );
    });
    if (first) properties.display = [first];
  }
  return { items, properties };
}

export function parseBaseline(text) {
  ensure(typeof text === "string");
  const spec = document(text);
  normalize(spec);
  return spec;
}

function equal(a, b) {
  if (a === b) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]));
}
const keys = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();

export function compareSpecs(key, previous, current) {
  ensure(
    typeof key === "string" &&
      key.length <= 1024 &&
      /^[a-zA-Z][a-zA-Z0-9]*(?:[./][a-zA-Z][a-zA-Z0-9]*)*$/.test(key),
    mismatch,
  );
  const module = key.replaceAll(".", "/");
  const before = document(previous),
    after = document(current);
  ensure(before.name === after.name && after.name === module.split("/").at(-1), mismatch);
  const { items: old, properties: left } = normalize(before),
    { items: next, properties: right } = normalize(after);
  const changes = [];
  const record = (path, change, compatible = false) => changes.push({ path, change, compatible });
  for (const k of keys(old, next)) {
    const path = "fields." + k;
    if (!Object.hasOwn(next, k)) record(path, "removed");
    else if (!Object.hasOwn(old, k)) {
      const f = next[k];
      record(
        path,
        "added",
        !f.required && empty(f.requiredWhen) && !f.unique && f.type !== "ref" && !f.computed,
      );
    } else if (!equal(old[k], next[k])) record(path, "changed");
  }
  for (const k of keys(left, right)) if (!equal(left[k], right[k])) record(k, "changed");
  return { module, changes, compatible: changes.every((row) => row.compatible) };
}
