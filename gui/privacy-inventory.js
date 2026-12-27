// Read the reviewed declaration only. Never connect to a database or echo a
// grant, mask, example, default, authored enumeration or operator identifier.
const execute = require("node:util").promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const { checkedSnapshot, publicField } = require("./project");
const { publicName } = require("./web/public-field-name.mjs");
const { FIELD_TYPES } = require("../utils/spec");
const withGoDeclarations = require("./go-declarations");
const reports = require("./privacy-report");
const rowLimit = 10000;
const byteLimit = 16 << 20;
const inputLimit = 8 << 20;
const metadataLimit = 8192;

function inputBytes(input) {
  if (typeof input !== "string" || !input.length || input.length > 4 * Math.ceil(inputLimit / 3))
    throw new UserError("Choose one JSON file up to 8 MiB.");
  const bytes = Buffer.from(input, "base64");
  if (bytes.length > inputLimit || bytes.toString("base64") !== input) {
    bytes.fill(0);
    throw new UserError("Choose one JSON file up to 8 MiB.");
  }
  return bytes;
}

// Large canonical base64 values can exceed the comparison reader's document
// limit. Remove only that string here, preserving the original JSON around it
// so duplicate, case-folded and escaped metadata keys still receive one check.
async function decode(text) {
  try {
    const { readComparisonJSON } = await import("./web/api-diff.mjs");
    const marker = '"input":"';
    const pos = text.indexOf(marker);
    let input;
    if (pos !== -1) {
      const from = pos + marker.length;
      const to = text.indexOf('"', from);
      if (to < from) throw new Error();
      input = text.slice(from, to);
      text = text.slice(0, from) + text.slice(to);
    }
    if (Buffer.byteLength(text) > metadataLimit) throw new Error();
    const request = readComparisonJSON(text);
    if (input !== undefined) {
      if (!Object.hasOwn(request, "input") || request.input !== "") throw new Error();
      request.input = input;
    }
    if (Object.hasOwn(request, "input")) inputBytes(request.input).fill(0);
    return request;
  } catch {
    throw new UserError("Choose a valid privacy request and one JSON file up to 8 MiB.");
  }
}
// Both CLI budgets count top-level declarations before projecting the
// allowed scalar fields. Never send hidden field names to explain a limit.
function maxRows(source) {
  const width = Object.keys(source.spec.fields || {}).length;
  return width ? Math.min(rowLimit, Math.floor(100000 / width)) : 0;
}
const fixtures = new Set([
  "string",
  "email",
  "integer",
  "number",
  "boolean",
  "dateOnly",
  "timeOnly",
  "date",
  "timestamp",
  "decimal",
  "percentage",
  "bigInteger",
  "url",
  "duration",
]);
const unavailable = () =>
  new UserError("Check the saved declarations and their size. Use the CLI for unsupported service profiles.");
const noExamples = () =>
  new UserError("This module has no eligible public sample values. Choose another module.");
function eligible(source, key) {
  if (!source || !key.split("/").every(publicName)) return false;
  const { spec, mod } = source;
  return (
    !spec.iam &&
    spec.domain !== "iam" &&
    !spec.contextPolicy &&
    !spec.queryPolicy &&
    !spec.accessRules?.length &&
    !spec.imports &&
    !spec.overrides &&
    !(mod.lockedViews?.includes("indexes") && mod.lockedViews?.includes("permissions"))
  );
}
function visible(source, parts) {
  if (
    !parts.length ||
    parts.length > 9 ||
    !parts.every((name) => publicName(name) && !Object.hasOwn(Object.prototype, name)) ||
    source.mod.lockedColumns?.includes(parts[0])
  )
    return;
  const field = publicField(source.spec, parts);
  if (field && Object.hasOwn(FIELD_TYPES, field.type)) return field;
}
function sampleField(field) {
  return !!field && !field.array && !field.immutable && field.updatable !== false && fixtures.has(field.type);
}
function projectReport(sources, raw) {
  const fields = [],
    names = new Set();
  for (const row of raw) {
    const { module: key, field, type, classification, exported } = row;
    const source = sources.get(key);
    if (
      !eligible(source, key) ||
      !["suspected", "unclassified"].includes(classification) ||
      row.mask ||
      row.readPermission ||
      row.writePermission ||
      typeof field !== "string"
    )
      continue;
    const parts = field.split(".");
    const declaration = visible(source, parts);
    if (!declaration || declaration.type !== type) continue;
    const id = key + "." + field;
    if (names.has(id)) throw unavailable();
    names.add(id);
    fields.push({ module: key, field, type, classification, exported: exported === true });
  }
  const modules = [
    ...new Set(
      fields
        .filter(
          (row) => !row.field.includes(".") && sampleField(visible(sources.get(row.module), [row.field])),
        )
        .map((row) => row.module),
    ),
  ];
  return {
    fields,
    hidden: raw.length - fields.length,
    modules,
    maxRows: Object.fromEntries(modules.map((key) => [key, maxRows(sources.get(key))])),
  };
}
function examples(source, rows, count) {
  if (!Array.isArray(rows) || rows.length !== count) throw unavailable();
  // Match the inventory projection even when a runtime emits other samples.
  const allowed = new Set(
    Object.keys(source.spec.fields).filter((name) => sampleField(visible(source, [name]))),
  );
  const clean = rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).filter(
        ([key, value]) =>
          allowed.has(key) &&
          ((typeof value === "number" && Number.isFinite(value)) ||
            typeof value === "boolean" ||
            (typeof value === "string" && value.length <= 128)),
      ),
    ),
  );
  if (clean.some((row) => Object.keys(row).length === 0)) throw noExamples();
  return clean;
}
async function run({ root, cli, files, sources, signal }, moduleName, count) {
  if (files.has("kimepop.json")) {
    const args = moduleName ? ["fixtures", moduleName, "--count", String(count)] : ["inventory"];
    return withGoDeclarations({ root, cli, files, sources, signal }, async (binary, options) => {
      const result = await execute(binary, ["privacy", ...args], { ...options, maxBuffer: byteLimit });
      return JSON.parse(result.stdout);
    });
  }
  const { inventory, fixtures, inspectDeclarations } = require("../commands/privacy");
  const modules = inspectDeclarations({ root }, files);
  return moduleName ? fixtures(modules, moduleName, count) : inventory(modules);
}
module.exports = async function privacy({ root, cli, signal }, data) {
  const { action, revision, module: moduleName, count } = data;
  const snapshot = action === "inventory";
  const upload = !snapshot && action !== "fixtures";
  if (upload) reports.check(data);
  else if (
    typeof revision !== "string" ||
    !(
      (snapshot && Object.keys(data).length === 2) ||
      (action === "fixtures" &&
        Object.keys(data).length === 4 &&
        typeof moduleName === "string" &&
        Number.isSafeInteger(count) &&
        count >= 1 &&
        count <= rowLimit)
    )
  )
    throw new UserError("Choose an inventory or between 1 and 10,000 rows for one saved module.");
  const { files, sources } = checkedSnapshot(root, revision);
  const go = files.has("kimepop.json");
  if (upload && !go) throw new UserError("File operations require a saved Go service.");
  const source = sources.get(moduleName);
  if (!snapshot && !eligible(source, moduleName))
    throw new UserError("Choose an eligible saved business module.");
  if (action === "fixtures" && count > maxRows(source))
    throw new UserError("Choose fewer rows. The limit is 100,000 top-level fields across all rows.");
  const context = { root, cli, files, sources, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) };
  let raw;
  try {
    raw = await run(context, upload ? undefined : moduleName, count);
  } catch {
    // Parser and CLI errors can contain paths or authored values.
    throw unavailable();
  }
  signal.throwIfAborted();
  checkedSnapshot(root, revision);
  if (snapshot || upload) {
    const report = projectReport(sources, raw);
    if (go) report.tools = reports.tools(sources, report.fields, raw, visible);
    if (snapshot) return { revision, ...report };
    const result = await reports.generate(context, data, report, inputBytes(data.input), byteLimit);
    signal.throwIfAborted();
    checkedSnapshot(root, revision);
    return result;
  }
  const result = { revision, module: moduleName, rows: examples(source, raw, count) };
  if (Buffer.byteLength(JSON.stringify(result)) > byteLimit)
    throw new UserError("Choose fewer rows to keep the download under 16 MiB.");
  return result;
};
module.exports.eligible = eligible;
module.exports.visible = visible;
module.exports.decode = decode;
