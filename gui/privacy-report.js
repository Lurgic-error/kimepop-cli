// File operations belong to the Go CLI. The console admits only the same
// public fields as its saved inventory, never a path, key or database handle.
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const execute = require("node:util").promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const withGoDeclarations = require("./go-declarations");

const actions = new Set(["discover", "register", "anonymize", "release", "pseudonymize"]);
const identifier = (value) => typeof value === "string" && value.length > 0 && value.length <= 128;
const grouped = (action) => action === "anonymize" || action === "release";
const object = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const invalid = () => new UserError("Check the operation and module, then confirm approval for this file.");
const onlyPublic = () =>
  new UserError("Use only the public field names listed for this module, including nested fields.");

function check(data) {
  const expected = ["action", "module", "revision", "input", "approved"];
  if (grouped(data.action)) expected.push("subject", "groups", "minimum");
  if (
    !actions.has(data.action) ||
    !identifier(data.module) ||
    !identifier(data.revision) ||
    data.approved !== true ||
    Object.keys(data).length !== expected.length ||
    !expected.every((name) => Object.hasOwn(data, name))
  )
    throw invalid();
  if (!grouped(data.action)) return;
  const { groups, minimum, subject } = data;
  if (!Number.isInteger(minimum) || minimum < 5 || minimum > 10000)
    throw new UserError("Choose a minimum of 5 to 10,000 distinct people per group.");
  if (
    !identifier(subject) ||
    !Array.isArray(groups) ||
    groups.length < 1 ||
    groups.length > (data.action === "release" ? 4 : 1) ||
    new Set(groups).size !== groups.length ||
    !groups.every(identifier) ||
    groups.includes(subject) ||
    (data.action === "anonymize" && groups.includes("count"))
  )
    throw new UserError("Choose a subject and distinct categories for this operation.");
}

// Build the same choices for display and execution. Never accept a client's
// field list as an authorization decision, even if it supplies a valid revision.
function tools(sources, fields, raw, visible) {
  const remaining = new Map();
  const modules = new Map();
  for (const item of raw) remaining.set(item.module, (remaining.get(item.module) || 0) + 1);
  for (const { module, field, type, classification } of fields) {
    remaining.set(module, remaining.get(module) - 1);
    if (field.includes(".")) continue;
    const declaration = visible(sources.get(module), [field]);
    if (!modules.has(module)) modules.set(module, { module, fields: [], subjects: [], groups: [] });
    const tool = modules.get(module);
    tool.fields.push(field);
    if (declaration.array) continue;
    if (["string", "ref", "objectId"].includes(type)) tool.subjects.push(field);
    if (
      classification === "unclassified" &&
      (type === "boolean" || (type === "enum" && declaration.values?.length <= 100))
    )
      tool.groups.push(field);
  }
  return [...modules.values()].map((tool) => ({
    ...tool,
    register:
      remaining.get(tool.module) === 0 &&
      tool.fields.length === Object.keys(sources.get(tool.module).spec.fields).length,
  }));
}

async function verifyInput(data, bytes, report) {
  const tool = report.tools.find((item) => item.module === data.module);
  if (!tool) throw invalid();
  if (
    grouped(data.action) &&
    (!tool.subjects.includes(data.subject) || !data.groups.every((field) => tool.groups.includes(field)))
  )
    throw invalid();
  if (data.action === "register" && !tool.register)
    throw new UserError("Use the Go CLI for registers that include hidden fields.");
  // The native reader also checks duplicate keys and validates the exact
  // original bytes. Parsing here only narrows the accepted file scope.
  let rows;
  try {
    const { readComparisonJSON } = await import("./web/api-diff.mjs");
    rows = readComparisonJSON(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new UserError("Use a UTF-8 JSON array of objects with distinct field names and bounded nesting.");
  }
  const register = data.action === "register";
  if (!Array.isArray(rows) || !rows.length || rows.length > (register ? 1000 : 10000) || !rows.every(object))
    throw new UserError(
      register
        ? "Provide 1 to 1,000 activities in a JSON array."
        : "Provide 1 to 10,000 records in a JSON array.",
    );
  if (register) {
    for (const activity of rows)
      if (!Array.isArray(activity.fields) || !activity.fields.every((field) => tool.fields.includes(field)))
        throw onlyPublic();
    return;
  }
  const allowed = new Set(
    report.fields.filter((item) => item.module === data.module).map((item) => item.field),
  );
  function inspect(record, prefix, depth) {
    if (depth > 9) throw onlyPublic();
    if (Array.isArray(record)) {
      for (const child of record) inspect(child, prefix, depth + 1);
    } else if (object(record)) {
      for (const [name, child] of Object.entries(record)) {
        const field = prefix + name;
        if (name.includes(".") || !allowed.has(field)) throw onlyPublic();
        inspect(child, field + ".", depth + 1);
      }
    }
  }
  for (const row of rows) {
    if (!Object.keys(row).length) throw onlyPublic();
    inspect(row, "", 0);
  }
}

function failure(action) {
  if (action === "register")
    return new UserError("Check the activity codes, retention period and coverage of all module fields.");
  if (grouped(action))
    return new UserError("Check that each subject has one consistent set of valid category values.");
  return new UserError("Check the JSON records for duplicate field names and the file limits.");
}

async function generate(context, data, report, bytes, byteLimit) {
  const { action, revision, module } = data;
  try {
    await verifyInput(data, bytes, report);
    const args = ["privacy", action, module, "--input", "approved.json"];
    if (grouped(action))
      args.push(
        "--subject",
        data.subject,
        "--group",
        data.groups.join(","),
        "--minimum",
        String(data.minimum),
      );
    try {
      return await withGoDeclarations(context, async (binary, options) => {
        context.signal.throwIfAborted();
        fs.writeFileSync(path.join(options.cwd, "approved.json"), bytes, { flag: "wx", mode: 0o600 });
        // A fresh key deliberately limits linkability to this single file.
        // It never comes from the browser or the operator's environment.
        const key = action === "pseudonymize" ? randomBytes(32) : null;
        try {
          if (key) options.env.KIMEPOP_PSEUDONYM_KEY = key.toString("base64");
          const { stdout } = await execute(binary, args, { ...options, maxBuffer: byteLimit });
          const rows = JSON.parse(stdout);
          const result = { action, revision, module, rows };
          if (
            !Array.isArray(rows) ||
            !rows.every(object) ||
            Buffer.byteLength(JSON.stringify(result)) > byteLimit
          )
            throw new Error();
          return result;
        } finally {
          key?.fill(0);
          delete options.env.KIMEPOP_PSEUDONYM_KEY;
        }
      });
    } catch {
      context.signal.throwIfAborted();
      // Child errors may include input, paths or diagnostic text.
      throw failure(action);
    }
  } finally {
    bytes.fill(0);
  }
}

module.exports = { check, tools, generate };
