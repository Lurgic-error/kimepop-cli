// The wire inventory mirrors internal/scaffold/api_diff.go. No evaluation,
// reference resolution or browser state is involved in a comparison.
export const apiDiffLimit = 8 << 20;
const keyLimit = 131072;
const text = new TextEncoder();
const methods = new Set(["get", "post", "patch", "put", "delete", "head", "options"]);
const shape = "Choose a valid OpenAPI 3 JSON document with generated paths and schemas.";
const duplicate = "Remove duplicate or ambiguous JSON keys from the OpenAPI document.";
const size = "Use an OpenAPI document up to 8 MiB with fewer entries or less nesting.";

class InvalidDocument extends Error {}
function ensure(ok, message = shape) {
  if (!ok) throw new InvalidDocument(message);
}
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const validText = (value) => !/[\uD800-\uDFFF]/u.test(value);
const label = (name) => name.length > 0 && name.length <= 4096 && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name);

function checkSize(raw) {
  ensure(raw.length <= apiDiffLimit && text.encode(raw).length <= apiDiffLimit, size);
}

// Go's schema.CheckJSON folds one rune at a time. JavaScript also expands
// dotted capital I when lowercasing and e.g. sharp S when uppercasing.
function foldedName(key) {
  const lower = key.replaceAll("\u0130", "i").toLowerCase();
  const upper = lower.toUpperCase();
  if (upper.length === lower.length) return upper;
  let folded = "";
  for (const letter of lower) {
    const capital = letter.toUpperCase();
    folded += capital.length === letter.length ? capital : letter;
  }
  return folded;
}

// JSON.parse keeps the last value of a duplicate key. Count all member
// separators outside strings first, then compare against the decoded tree.
// This also detects two names written with different Unicode escapes.
function memberCount(raw) {
  checkSize(raw);
  let depth = 0,
    members = 0,
    commas = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      while (++i < raw.length && raw[i] !== '"') if (raw[i] === "\\") i++;
    } else if (ch === "{" || ch === "[") ensure(++depth <= 100, size);
    else if (ch === "}" || ch === "]") depth--;
    else if (ch === ":") ensure(++members <= keyLimit, size);
    else if (ch === ",") ensure(++commas < 4 * keyLimit, size);
  }
  return members;
}

// Shared with module comparisons. Callers enforce their format and any
// stricter limits after this data-only, duplicate-free JSON check.
export function readComparisonJSON(input) {
  const raw = typeof input === "string";
  const count = raw ? memberCount(input) : undefined;
  const doc = raw ? JSON.parse(input) : input;
  let members = 0,
    chars = 0,
    nodes = 0;
  const stack = new Set();
  function check(value, depth) {
    ensure(++nodes <= 4 * keyLimit, size);
    if (value === null || typeof value === "boolean" || Number.isFinite(value)) return;
    if (typeof value === "string") {
      ensure((chars += value.length) <= apiDiffLimit, size);
      ensure(validText(value));
      return;
    }
    ensure(typeof value === "object" && !stack.has(value));
    ensure(depth < 100, size);
    const array = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    ensure(array ? proto === Array.prototype : proto === Object.prototype || proto === null);
    stack.add(value);
    const keys = Reflect.ownKeys(value);
    if (array) ensure(keys.length === value.length + 1 && value.length <= 4 * keyLimit, size);
    const names = new Set();
    for (const key of keys) {
      if (array && key === "length") continue;
      ensure(typeof key === "string" && validText(key));
      if (array) ensure(Number.isInteger(+key) && +key >= 0 && +key < value.length && String(+key) === key);
      else {
        ensure(++members <= keyLimit && (chars += key.length) <= apiDiffLimit, size);
        const folded = foldedName(key);
        ensure(!names.has(folded), duplicate);
        names.add(folded);
      }
      // Plain object input is for trusted parsed documents. Even there, do
      // not run accessors or a custom serializer while inspecting values.
      const own = Object.getOwnPropertyDescriptor(value, key);
      ensure(own?.enumerable && Object.hasOwn(own, "value"));
      check(own.value, depth + 1);
    }
    stack.delete(value);
  }
  check(doc, 0);
  if (raw) ensure(members === count, duplicate);
  else checkSize(JSON.stringify(doc));
  return doc;
}

function read(input) {
  const doc = readComparisonJSON(input);
  ensure(
    object(doc) && typeof doc.openapi === "string" && /^3\.\d+\.\d+$/.test(doc.openapi) && object(doc.paths),
  );
  return doc;
}

function inventory(input) {
  try {
    const doc = read(input);
    const entries = new Map();
    let keyChars = 0;
    function add(key, value) {
      ensure(!entries.has(key), duplicate);
      ensure((keyChars += key.length) <= apiDiffLimit, size);
      entries.set(key, value);
    }
    for (const [path, item] of Object.entries(doc.paths)) {
      ensure(label(path) && path.startsWith("/") && !/[?#]/.test(path) && object(item));
      for (const [method, op] of Object.entries(item)) {
        ensure(object(op));
        if (!methods.has(method)) continue;
        for (const key of ["operationId", "x-permission"])
          ensure(op[key] == null || typeof op[key] === "string");
        for (const key of ["security", "parameters"]) ensure(op[key] == null || Array.isArray(op[key]));
        for (const key of ["requestBody", "responses"]) ensure(op[key] == null || object(op[key]));
        add(method.toUpperCase() + " " + path, [
          op.operationId ?? null,
          op["x-permission"] ?? null,
          op.security ?? null,
          op.parameters ?? null,
          op.requestBody ?? null,
          op.responses ?? null,
        ]);
      }
    }
    ensure(doc.components === undefined || object(doc.components));
    const schemas = doc.components?.schemas;
    ensure(schemas === undefined || object(schemas));
    for (const [name, def] of Object.entries(schemas || {})) {
      ensure(label(name) && object(def));
      ensure(def.properties === undefined || object(def.properties));
      ensure(def.required == null || Array.isArray(def.required));
      ensure(def.type == null || typeof def.type === "string" || Array.isArray(def.type));
      ensure(def.enum == null || Array.isArray(def.enum));
      for (const [key, field] of Object.entries(def.properties || {})) {
        ensure(label(key) && (object(field) || typeof field === "boolean"));
        if (object(field)) {
          const { description, example, ...wire } = field;
          add(name + "." + key, wire);
        } else add(name + "." + key, field);
      }
      add("schema " + name, [def.required ?? null, def.type ?? null, def.enum ?? null]);
    }
    return entries;
  } catch (error) {
    // Never surface parser excerpts or submitted values to a terminal or UI.
    throw new Error(error instanceof InvalidDocument ? error.message : shape);
  }
}

function equal(left, right) {
  if (left === right) return true;
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object" ||
    Array.isArray(left) !== Array.isArray(right)
  )
    return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && equal(left[key], right[key]))
  );
}

// Go sorts UTF-8 bytes. Unicode scalar order agrees even for code points
// above U+FFFF where JavaScript's default UTF-16 ordering would diverge.
function order(left, right) {
  for (let i = 0; i < left.length && i < right.length; ) {
    const a = left.codePointAt(i),
      b = right.codePointAt(i);
    if (a !== b) return a - b;
    i += a > 0xffff ? 2 : 1;
  }
  return left.length - right.length;
}

export function validateOpenAPI(input) {
  inventory(input);
}

export function compareOpenAPI(before, after) {
  const previous = inventory(before),
    current = inventory(after);
  const rows = [];
  for (const key of [...previous.keys()].sort(order)) {
    if (!current.has(key)) rows.push({ key, change: "removed" });
    else if (!equal(previous.get(key), current.get(key))) rows.push({ key, change: "changed" });
  }
  for (const key of [...current.keys()].sort(order))
    if (!previous.has(key)) rows.push({ key, change: "added" });
  return rows;
}
