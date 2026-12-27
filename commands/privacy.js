// The privacy commands never connect to a database or read examples,
// defaults or enum values into their results. Mirror internal/scaffold/privacy.go.
const fs = require("node:fs");
const path = require("node:path");
const { UserError, resolveProject } = require("../utils/project");
const { patterns } = require("../gui/web/field-options.mjs");
const { valid } = require("../templates/core/utils/fieldValues");
const { readComparisonJSON } = require("../gui/web/api-diff.mjs");
const { read, parse } = require("./declarationFile");

const suspected =
  /email|mobile|phone|passport|nationalid|taxid|address|birth|password|secret|token|fullname|firstname|lastname|accountnumber/i;
const sensitiveTypes = new Set(["email", "phone", "address", "coordinates", "geometry", "actor"]);
const serverOwned = (field) => field.internal || field.type === "sequence" || field.computed;
function classification(field) {
  if (field.classification) return field.classification;
  if (field.type === "secret" || field.type === "encrypted") return field.type;
  if (serverOwned(field)) return "internal";
  if (field.inputOnly) return "input-only";
  return suspected.test(field.name) || sensitiveTypes.has(field.type) ? "suspected" : "unclassified";
}

// Take the Map from inspectSnapshot. No module object, record, user message
// or field options are forwarded wholesale to the inventory.
function inventory(modules) {
  const rows = [];
  let bytes = 0;
  function visit(module, fields, prefix) {
    const ordered = fields.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const field of ordered) {
      const name = prefix + field.name;
      const row = {
        classification: classification(field),
        // Node services have no declared exportFields projection.
        exported: false,
        field: name,
        mask: field.mask || "",
        module,
        readPermission: field.readPermission || "",
        type: field.type,
        writePermission: field.writePermission || "",
      };
      bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
      if (bytes > 16 * 1024 * 1024)
        throw new UserError("Inventory exceeds the 16 MiB limit. Inspect a smaller service.");
      rows.push(row);
      if (field.children) visit(module, field.children, name + ".");
    }
  }
  for (const key of [...modules.keys()].sort()) visit(key, modules.get(key).fields, "");
  return rows;
}

function candidate(f, i) {
  switch (f.type) {
    case "string":
      return "sample-" + i;
    case "email":
      return "sample-" + i + "@example.invalid";
    case "integer":
    case "number":
      return i;
    case "boolean":
      return i % 2 === 1;
    case "dateOnly":
      return "2026-04-27";
    case "timeOnly":
      return "12:00:00";
    case "date":
    case "timestamp":
      return "2026-04-27T00:00:00.000Z";
    case "decimal":
    case "percentage":
      return f.scale ? "1." + "0".repeat(f.scale) : "1";
    case "bigInteger":
      return "9007199254740993";
    case "url":
      return "https://example.org";
    case "duration":
      return "24h";
  }
}

function fits(field, value) {
  if (value === undefined) return false;
  if (typeof value === "number")
    return (field.min == null || value >= field.min) && (field.max == null || value <= field.max);
  if (typeof value === "boolean") return true;
  if (value.length < field.minLength || value.length > field.maxLength) return false;
  // Never compile arbitrary patterns from imported code for this report.
  if (field.pattern && (!Object.hasOwn(patterns, field.pattern) || !new RegExp(field.pattern).test(value)))
    return false;
  return ["string", "email", "date"].includes(field.type) || valid(field, value);
}

function fixtures(modules, key, count = 1) {
  const module = typeof key === "string" && modules.get(key.replaceAll(".", "/"));
  if (!module || module.domain === "iam" || module.iam)
    throw new UserError("Choose an existing business module in this service.");
  if (!Number.isSafeInteger(count) || count < 1 || count > 10000 || count * module.fields.length > 100000)
    throw new UserError("Choose 1 to 10,000 samples with at most 100,000 fields in total.");
  const fields = module.fields.filter(
    (f) =>
      !(
        f.classification ||
        f.visibleWhen ||
        f.array ||
        f.immutable ||
        f.parent ||
        f.inputOnly ||
        f.updatable === false ||
        f.copyOf ||
        serverOwned(f)
      ),
  );
  // Cap allocation before repeating long field names across a large result.
  const size = fields.reduce((n, f) => n + Buffer.byteLength(f.name) + 48, 3);
  if (count * size > 16 * 1024 * 1024) throw new UserError("Choose fewer samples for a result under 16 MiB.");
  return Array.from({ length: count }, (_, i) => {
    const row = {};
    for (const f of fields) {
      const value = candidate(f, i + 1);
      if (fits(f, value)) row[f.name] = value;
    }
    return row;
  });
}

// Read the manifest and static declarations only. The shared inspector
// normalizes parents and references against this in-memory file set.
function inspectDeclarations(selected, snapshot) {
  const { staticNodeSpec, readStaticNodeSpec } = require("../gui/source-inspector");
  const { inspectSnapshot } = require("./inspect");
  try {
    if (!path.isAbsolute(selected.root) || !fs.lstatSync(selected.root).isDirectory()) throw Error();
    const canonical = fs.realpathSync(selected.root);
    // Always isolate the inspector's caches from other operations.
    const project = resolveProject(canonical);
    if (project.root !== canonical || (snapshot !== undefined && !(snapshot instanceof Map))) throw Error();
    const files = new Map();
    const budget = { remaining: 16 * 1024 * 1024 };
    const extension = /\.spec\.(?:js|json|ya?ml)$/;
    let size = 0,
      entries = 0;
    function capture(rel) {
      const text = read(project.root, path.join(project.root, rel));
      const data = Buffer.from(text);
      size += data.length;
      if (size > 16 * 1024 * 1024) throw Error();
      if (snapshot && !data.equals(snapshot.get(rel)?.data)) throw Error();
      files.set(rel, { data });
      return text;
    }
    function walk(dir, depth) {
      if (depth > 64) throw Error();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (++entries > 100000 || entry.isSymbolicLink()) throw Error();
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(file, depth + 1);
          continue;
        }
        if (!extension.test(entry.name)) continue;
        if (!entry.isFile() || !entry.name.endsWith(".spec.js")) throw Error();
        const key = path.relative(project.modulesDir, dir).split(path.sep).join("/");
        const text = capture("src/modules/" + key + "/" + entry.name);
        // The inspector recognizes byte-identical shipped IAM presets. Their
        // plural folders and trusted literal syntax differ from business specs.
        if (["roles", "sessions", "users"].includes(key) && readStaticNodeSpec(key, text).prefix === "")
          continue;
        const spec = parse(staticNodeSpec(text).json, budget);
        if (spec.name !== path.basename(dir)) throw Error();
      }
    }
    for (const dir of [project.srcDir, project.coreDir, project.modulesDir])
      if (!fs.lstatSync(dir).isDirectory()) throw Error();
    readComparisonJSON(capture("package.json"));
    walk(project.modulesDir, 0);
    if (snapshot)
      for (const rel of snapshot.keys()) {
        if (rel.startsWith("src/modules/") && extension.test(rel) && !files.has(rel)) throw Error();
      }
    return inspectSnapshot(project, files).modules;
  } catch {
    // Do not relay a parser error that can include an authored literal.
    throw new UserError(
      "Refresh this service and check its manifest, static JSON module declarations and local references. File links and dynamic declarations are unsupported.",
    );
  }
}

function run(action, key, { count } = {}) {
  if (count !== undefined && !/^[1-9][0-9]{0,4}$/.test(count))
    throw new UserError("Choose a whole number of samples between 1 and 10,000.");
  const modules = inspectDeclarations(resolveProject());
  const rows =
    action === "inventory"
      ? inventory(modules)
      : fixtures(modules, key, count === undefined ? 1 : Number(count));
  console.log(JSON.stringify(rows));
}
module.exports = { inventory, fixtures, inspectDeclarations, run };
