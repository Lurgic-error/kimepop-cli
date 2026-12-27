// Compare one public declaration in a trusted service session. Only paths,
// change kinds and compatibility decisions may leave the local console.
const fs = require("node:fs");
const path = require("node:path");
const execute = require("node:util").promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const { safeText, publicDefinition, staticNodeSpec } = require("./source-inspector");
const { checkedSnapshot } = require("./project");
const withGoDeclarations = require("./go-declarations");

const invalid = () =>
  new UserError(
    "Choose a complete public module specification in UTF-8 JSON. Use the CLI for protected, imported or custom definitions.",
  );
const wrong = () => new UserError("Choose an earlier specification for the same module.");
const maxBytes = 256 * 1024;
function declaration(text, go, parse) {
  if (typeof text !== "string" || !text || Buffer.byteLength(text) > maxBytes)
    throw new UserError("Choose one specification up to 256 KiB.");
  const raw = safeText({ data: Buffer.from(text) });
  if (!raw) throw invalid();
  const json = go || raw.trimStart().startsWith("{") ? raw : staticNodeSpec(raw)?.json;
  if (!json || !publicDefinition("module.spec.json", json)) throw invalid();
  const doc = parse(json);
  if (
    !doc ||
    !doc.fields ||
    doc.iam ||
    doc.domain === "iam" ||
    doc.contextPolicy ||
    doc.queryPolicy ||
    doc.accessRules?.length ||
    Object.hasOwn(doc, "imports") ||
    Object.hasOwn(doc, "overrides")
  )
    throw invalid();
  return { json, doc };
}

async function compareGo(context, moduleName, json) {
  return withGoDeclarations(context, async (binary, options) => {
    // The approved input is a literal JSON object with no import directives.
    // Use a constant name in the private staging area, never a client file path.
    fs.writeFileSync(path.join(options.cwd, "previous.json"), json, { mode: 0o600, flag: "wx" });
    let output,
      exit = 0;
    try {
      output = await execute(binary, ["spec-diff", moduleName, "previous.json"], options);
    } catch (error) {
      if (error.code !== 1 || error.killed || context.signal.aborted) throw invalid();
      // The native command intentionally returns a nonzero status alongside
      // the report for changes requiring review. Other failures have no report.
      output = error;
      exit = 1;
    }
    const native = JSON.parse(output.stdout);
    if (native.compatible !== (exit === 0)) throw invalid();
    return native;
  });
}

function receipt(moduleName, revision, report) {
  if (
    report?.module !== moduleName ||
    !Array.isArray(report.changes) ||
    report.compatible !== report.changes.every((c) => c?.compatible === true)
  )
    throw invalid();
  const changes = report.changes.map(({ path, change, compatible }) => {
    if (
      typeof path !== "string" ||
      !/^(?:fields\.)?[A-Za-z][A-Za-z0-9_]*$/.test(path) ||
      !["added", "removed", "changed"].includes(change) ||
      typeof compatible !== "boolean"
    )
      throw invalid();
    return { path, change, compatible };
  });
  return { revision, module: moduleName, compatible: report.compatible, changes };
}

module.exports = async function compare({ root, cli, signal }, request) {
  const { revision, module: moduleName, baseline } = request;
  if (
    typeof revision !== "string" ||
    typeof moduleName !== "string" ||
    !/^[a-zA-Z][a-zA-Z0-9]*(?:\/[a-zA-Z][a-zA-Z0-9]*)*$/.test(moduleName) ||
    typeof baseline !== "string" ||
    Object.keys(request).length !== 3
  )
    throw wrong();
  const { files, sources } = checkedSnapshot(root, revision);
  const source = sources.get(moduleName);
  if (!source || source.spec.name !== moduleName.split("/").at(-1)) throw wrong();
  try {
    const { parseBaseline, compareSpecs } = await import("./web/spec-diff.mjs");
    const { readComparisonJSON } = await import("./web/api-diff.mjs");
    const go = files.has("kimepop.json");
    const parse = go ? readComparisonJSON : parseBaseline;
    const saved = declaration(safeText(files.get(source.rel)), go, parse);
    const previous = declaration(baseline, go, parse);
    if (previous.doc.name !== source.spec.name) throw wrong();
    const report = go
      ? await compareGo(
          { root, cli, files, sources, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) },
          moduleName,
          previous.json,
        )
      : compareSpecs(moduleName, previous.doc, saved.doc);
    signal.throwIfAborted();
    // Invalidate the result if the selected source changed during comparison.
    checkedSnapshot(root, revision);
    return receipt(moduleName, revision, report);
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw invalid();
  }
};
