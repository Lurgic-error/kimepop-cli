// Local Go approval plans are files, separate from service status transitions.
// No authored code, roles, credentials or operator-supplied paths enter the compiler.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { promisify, isDeepStrictEqual } = require("node:util");
const execute = promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const { checkedSnapshot } = require("./project");
const { withPrivateGo, executable } = require("./go-declarations");
const { readComparisonJSON } = require("./web/api-diff.mjs");
const limit = 1 << 20;
const profile = {
  editor: { args: ["design", "editor.html"], inputs: [], output: "workflow-editor.html" },
  validate: { args: ["validate", "workflow.json"], inputs: ["workflow.json"] },
  simulate: {
    args: ["simulate", "workflow.json", "facts.json"],
    inputs: ["workflow.json", "facts.json"],
    output: "review-plan.json",
  },
  import: { args: ["import-bpmn", "workflow.bpmn"], inputs: ["workflow.bpmn"], output: "workflow.json" },
  export: { args: ["export-bpmn", "workflow.json"], inputs: ["workflow.json"], output: "workflow.bpmn" },
};
const invalid = () =>
  new UserError("Choose one saved service and the workflow files requested by this operation.");
const refused = (kind) =>
  new UserError(
    {
      editor: "Check that the installed Go CLI and local console match before preparing the editor.",
      validate: "Check workflow names, version, stage IDs, permissions, conditions and reviewer counts.",
      simulate: "Check the plan and example facts. Every stage needs a matching review group.",
      import: "Use the Kimepop BPMN profile for sequential human tasks with one start and end.",
      export:
        "BPMN needs sequential human tasks, one group with one reviewer per stage and no routing conditions or role restrictions.",
    }[kind],
  );
const object = (v) => v && typeof v === "object" && !Array.isArray(v);
function decode(raw) {
  if (typeof raw !== "string" || !raw.length || raw.length > 4 * Math.ceil(limit / 3)) throw invalid();
  const bytes = Buffer.from(raw, "base64");
  if (raw !== bytes.toString("base64") || bytes.length > limit) throw invalid();
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}
function summary(doc, stages = doc.stages) {
  if (
    !object(doc) ||
    !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/.test(doc.name) ||
    typeof doc.name !== "string" ||
    !Number.isSafeInteger(doc.version) ||
    doc.version < 1 ||
    !Array.isArray(stages) ||
    !stages.length ||
    stages.length > 128 ||
    stages.some((s) => !Array.isArray(s.groups) || !s.groups.length || s.groups.length > 64)
  )
    throw invalid();
  return {
    name: doc.name,
    version: doc.version,
    stages: stages.length,
    groups: stages.reduce((n, s) => n + s.groups.length, 0),
  };
}
function sequentialPlan(doc) {
  return {
    name: doc.name,
    version: doc.version,
    stages: doc.stages.map((s) => ({
      id: s.id,
      groups: s.groups.map((g) => ({ id: g.id, permission: g.permission, quorum: g.quorum })),
    })),
  };
}
module.exports = async function workflowFiles({ root, signal }, input) {
  const { kind, documents, revision } = input;
  if (
    typeof kind !== "string" ||
    !Object.hasOwn(profile, kind) ||
    !Array.isArray(documents) ||
    documents.length !== profile[kind].inputs.length ||
    typeof revision !== "string" ||
    Object.keys(input).length !== 3
  )
    throw invalid();
  const { files } = checkedSnapshot(root, revision);
  // Use only the selected service identity. Node applications and their
  // dependencies must never be evaluated to inspect an approval document.
  const go = files.has("kimepop.json");
  const config = JSON.parse(files.get(go ? "kimepop.json" : "package.json").data);
  const name = config.name;
  const database = go ? config.database : config.kimepop?.database || "mongodb";
  const cli = [executable(root, [process.env.KIMEPOP_GO || "kimepop-go"])];
  const { args, inputs, output } = profile[kind];
  const stop = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
  let result;
  try {
    const text = documents.map(decode);
    const workflow = inputs[0] === "workflow.json" ? readComparisonJSON(text[0]) : null;
    if (workflow) summary(workflow);
    if (kind === "simulate") {
      const facts = readComparisonJSON(text[1]);
      if (!object(facts) || Object.values(facts).some((value) => typeof value !== "string")) throw invalid();
    }
    result = await withPrivateGo({ root, cli, signal: stop }, async (binary, options) => {
      const target = (name) => path.join(options.cwd, name);
      const write = (name, data) => fs.writeFileSync(target(name), data, { flag: "wx", mode: 0o600 });
      // The CLI requires a project context even for its offline process library.
      write("kimepop.json", JSON.stringify({ name, database }));
      fs.mkdirSync(target("internal/modules"), { recursive: true, mode: 0o700 });
      inputs.forEach((name, i) => write(name, text[i]));
      const run = async (args) =>
        (
          await execute(binary, ["workflow", ...args], {
            ...options,
            timeout: 28000,
            encoding: "utf8",
            maxBuffer: limit,
          })
        ).stdout;
      let data = await run(args);
      const response = { kind, revision };
      if (kind === "editor") {
        const file = target("editor.html"),
          stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw invalid();
        data = fs.readFileSync(file);
        // Only the reviewed built-in offline template is an executable download.
        if (
          createHash("sha256").update(data).digest("hex") !==
          "3e6a3e168d751185471656d9f54c2d498c496624db97aa22391fd8c706f37408"
        )
          throw invalid();
      } else if (kind === "validate") {
        if (data.trim() !== "valid workflow " + workflow.name + " " + workflow.version) throw invalid();
        return { ...response, ...summary(workflow) };
      } else if (kind === "import") {
        Object.assign(response, summary(readComparisonJSON(data)));
      } else if (kind === "export") {
        // Even accepted XML must preserve every task and permission on reimport.
        write("roundtrip.bpmn", data);
        const imported = readComparisonJSON(await run(["import-bpmn", "roundtrip.bpmn"]));
        if (!isDeepStrictEqual(imported, sequentialPlan(workflow))) throw invalid();
        Object.assign(response, summary(workflow));
      } else {
        const stages = readComparisonJSON(data);
        if (stages.length !== workflow.stages.length || stages.some((s, i) => s.id !== workflow.stages[i].id))
          throw invalid();
        Object.assign(response, summary(workflow, stages));
      }
      const bytes = Buffer.from(data);
      if (!bytes.length || bytes.length > limit) throw invalid();
      return { ...response, filename: output, bytes: bytes.length, bundle: bytes.toString("base64") };
    });
  } catch {
    throw refused(kind);
  }
  stop.throwIfAborted();
  checkedSnapshot(root, revision);
  return result;
};
