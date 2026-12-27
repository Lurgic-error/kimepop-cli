import { readComparisonJSON } from "./api-diff.mjs";
import { localFileTools } from "./contract-tools.js";
import { el } from "./ui.js";

function selectedGroups(result) {
  const bytes = Uint8Array.from(atob(result.bundle), (ch) => ch.charCodeAt(0));
  const stages = readComparisonJSON(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!Array.isArray(stages) || stages.length !== result.stages) throw Error();
  const rows = el("ol", { "aria-label": "Selected review groups" });
  let count = 0;
  for (const stage of stages) {
    for (const group of stage.groups) {
      if (++count <= 12)
        rows.append(
          el(
            "li",
            {},
            el("strong", {}, stage.id),
            el("span", {}, group.id + " · " + group.quorum + (group.quorum === 1 ? " vote" : " votes")),
          ),
        );
    }
  }
  if (count !== result.groups) throw Error();
  return count <= 12
    ? [rows]
    : [
        rows,
        el("small", {}, "Showing the first 12 groups. Download the full plan to review all " + count + "."),
      ];
}

const profile = {
  title: "Workflow files",
  icon: "file",
  buttonClass: "",
  className: "workflow-files",
  page: "Workflow",
  operation: "Workflow operation",
  limit: 1 << 20,
  outputLimit: 1 << 20,
  sizeWarning: "Choose a nonempty file in the displayed format, up to 1 MiB.",
  error: "Could not verify this workflow result. Reopen Workflow and try again.",
  invalid: "Choose a valid UTF-8 document. Check for repeated keys or malformed JSON.",
  limits: (kind) =>
    kind === "editor" ? "" : "Up to 1 MiB per file. Use example data and remove private information.",
  tools: {
    validate: {
      label: "Check",
      prompt: "Check workflow",
      slots: ["Workflow JSON"],
      help: "Check a standalone plan with the local Go CLI. The module’s status transitions stay unchanged.",
    },
    simulate: {
      label: "Simulate",
      prompt: "Simulate plan",
      slots: ["Workflow JSON", "Example facts JSON"],
      name: "review-plan.json",
      type: "application/json",
      help: "See which review groups would be selected. Supply string values in a JSON object. Use {} for a plan without conditions.",
    },
    bpmn: {
      label: "BPMN",
      prompt: "Convert file",
      slots: ["Workflow JSON or BPMN"],
      accept: ".json,.bpmn,application/json,application/xml",
      help: "Convert a sequential approval plan to BPMN or import its BPMN file. Each stage needs one reviewer and no conditions.",
      resolve: (inputs) =>
        inputs[0].unit === "BPMN"
          ? { kind: "import", name: "workflow.json", type: "application/json" }
          : { kind: "export", name: "workflow.bpmn", type: "application/xml" },
    },
    editor: {
      label: "Editor",
      prompt: "Prepare editor",
      slots: [],
      name: "workflow-editor.html",
      type: "text/html",
      help: "Download the offline Go workflow editor. Open it locally to arrange stages and reviewer groups, then download the plan as JSON. Use Check to verify it.",
    },
  },
  type(name, kind) {
    if (/\.json$/i.test(name)) return "JSON";
    if (kind === "bpmn" && /\.bpmn$/i.test(name)) return "BPMN";
  },
  parse(kind, text, type, index) {
    if (type === "BPMN") return { unit: type };
    const doc = readComparisonJSON(text);
    const object = doc && typeof doc === "object" && !Array.isArray(doc);
    if (index === 1) {
      if (!object || Object.values(doc).some((value) => typeof value !== "string"))
        return { issue: "Use a JSON object with string values for example facts." };
    } else if (
      !object ||
      !doc.name ||
      !Number.isSafeInteger(doc.version) ||
      !Array.isArray(doc.stages) ||
      !doc.stages.length
    ) {
      return {
        issue: "Use an approval plan with a name, version and stages. You can create one with Editor.",
      };
    }
    return { unit: type };
  },
  result(kind, mode, r) {
    if (kind === "editor")
      return [mode.name, r.bytes.toLocaleString() + " bytes · Open locally in your browser."];
    if (
      !Number.isSafeInteger(r.stages) ||
      r.stages < 1 ||
      r.stages > 128 ||
      !Number.isSafeInteger(r.groups) ||
      r.groups < r.stages ||
      r.groups > 64 * r.stages ||
      typeof r.name !== "string" ||
      !Number.isSafeInteger(r.version)
    )
      throw Error();
    const counts =
      r.stages +
      (r.stages === 1 ? " stage" : " stages") +
      " · " +
      r.groups +
      (r.groups === 1 ? " group" : " groups");
    return [
      (kind === "validate" ? "Valid workflow" : mode.name) + " · " + r.name + " v" + r.version,
      counts,
      ...(kind === "simulate" ? selectedGroups(r) : []),
    ];
  },
};
export function workflowFiles({ workspace, request, signal }) {
  const { revision } = workspace;
  return localFileTools(
    {
      project: workspace.design.name,
      revision,
      signal,
      compile: (kind, documents, stop) => request("/source/workflow", { revision, kind, documents }, stop),
      check: async (stop) => (await request("/project", {}, stop)).revision,
    },
    profile,
  );
}
