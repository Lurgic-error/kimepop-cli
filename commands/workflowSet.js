const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual: equal } = require("node:util");
const { resolveProject } = require("../utils/project");
const { workspaceSummary, checkedSnapshot } = require("../gui/project");
const { staticNodeSpec } = require("../gui/source-inspector");
const { commit } = require("../gui/source-files");
const { inspectSnapshot } = require("./inspect");

const rules = require("./workflowManaged");
const { WorkflowError, reject } = rules;
const invalid =
  "Use a nonempty JSON object mapping declared source statuses to unique lists of destinations.";
const protectedGraph =
  "This workflow is protected. Review its rules, actions and status changes in the GUI or original source.";
const stale = "The project or graph changed. Run workflow set with --dry-run again.";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// JSON.parse verifies syntax but accepts duplicate keys. Reject ambiguous
// literals at any depth, and locate just the requested top-level value to
// leave the author's prologue, formatting and numeric literals untouched.
function literal(json, property = "transitions") {
  const value = JSON.parse(json);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error();
  const stack = [];
  let start, end;
  for (const { 0: token, index } of json.matchAll(/"(?:[^"\\]|\\.)*"(?:\s*:)?|[{}\[\],]/gu)) {
    if (stack.length === 1 && start !== undefined && end === undefined && (token === "," || token === "}"))
      end = index;
    if (token === "[" || token === "{") {
      if (stack.length >= 64) throw Error();
      stack.push(token === "{" ? new Set() : null);
    } else if (token === "]" || token === "}") stack.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1));
      const keys = stack.at(-1);
      if (key === "__proto__" || keys.has(key)) throw Error();
      keys.add(key);
      if (stack.length === 1 && key === property) start = index + token.length;
    }
  }
  return { value, start, end };
}

function input(file) {
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.size > 1 << 20) throw Error();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const current = fs.fstatSync(fd);
      if (
        !current.isFile() ||
        current.dev !== info.dev ||
        current.ino !== info.ino ||
        current.size !== info.size
      )
        throw Error();
      const buffer = Buffer.alloc(current.size + 1);
      if (fs.readSync(fd, buffer, 0, buffer.length, 0) !== current.size) throw Error();
      return buffer.subarray(0, current.size);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    reject("Choose a readable local graph file up to 1 MiB without symbolic links.");
  }
}

function graph(bytes, before) {
  let edges;
  try {
    edges = literal(decoder.decode(bytes)).value;
  } catch {
    reject(invalid);
  }
  const states = new Set(before.statuses);
  if (!Object.keys(edges).length) reject(invalid);
  for (const [state, list] of Object.entries(edges)) {
    if (
      !states.has(state) ||
      !Array.isArray(list) ||
      new Set(list).size !== list.length ||
      list.some((target) => !states.has(target))
    )
      reject(invalid);
    if (
      before.transitions &&
      list.some((target) => target !== state && !before.transitions[state].includes(target))
    )
      reject(
        "This would reopen a restricted transition. Review the wider graph in the GUI or original source.",
      );
  }
  return Object.fromEntries(
    [...states].map((state) => [state, Object.hasOwn(edges, state) ? edges[state] : []]),
  );
}

function patch(data, expected, changes) {
  try {
    const text = decoder.decode(data);
    const { prefix, json } = staticNodeSpec(text);
    const { value } = literal(json);
    if (!equal(value, expected)) throw Error();
    const indent = /\r?\n([ \t]+)"/.exec(json)?.[1];
    const newline = json.includes("\r\n") ? "\r\n" : "\n";
    let next = json;
    for (const [name, change] of Object.entries(changes)) {
      const { start, end } = literal(next, name);
      const encoded = JSON.stringify(change, null, indent).replaceAll("\n", newline + (indent || ""));
      const insert = start === undefined;
      const offset = insert ? next.slice(0, -1).trimEnd().length : start;
      const before = insert ? (indent ? "," + newline + indent : ", ") + JSON.stringify(name) + ": " : " ";
      next = next.slice(0, offset) + before + encoded + next.slice(insert ? offset : end);
    }
    if (!equal(JSON.parse(next), { ...expected, ...changes })) throw Error();
    return Buffer.from(prefix + next + text.slice(prefix.length + json.length));
  } catch {
    reject("Use one static JSON declaration without repeated keys.");
  }
}

async function checkDeliveries(files, name, module) {
  const entry = files.get("integrations/contracts.json");
  if (!entry) return;
  try {
    const { contracts } = require("../templates/core/service-links/contract");
    const { checkTransitionDelivery } = await import("../gui/web/design.mjs");
    const installed = contracts(literal(decoder.decode(entry.data)).value);
    if (installed.service !== name) throw Error();
    for (const link of installed.integrations)
      if (link.source === name && link.sourceModule === module.name) checkTransitionDelivery(link, module);
  } catch {
    reject("Check this service’s installed deliveries in Architecture before changing transitions.");
  }
}

function context(root, key) {
  const project = resolveProject(root);
  if (project.root !== root) reject("Run workflow set in the generated service root.");
  const folder = fs.lstatSync(root, { bigint: true });
  const { revision, stamp } = workspaceSummary(root);
  const { files, sources } = checkedSnapshot(root, revision);
  const source = sources.get(key);
  const before = inspectSnapshot({ ...project }, files);
  const current = before.modules.get(key);
  if (!source || !current?.statuses?.length || files.has("kimepop.json"))
    reject("Choose a Node.js module with declared statuses.");
  return { root, key, project, folder, revision, stamp, files, source, before, current };
}

async function prepare(root, key, graphFile, managed = false) {
  const snapshot = context(root, key);
  const { project, folder, revision, stamp, files, source, before, current } = snapshot;
  const { spec, rel, mod } = source;
  if (
    spec.domain === "iam" ||
    spec.iam ||
    spec.lockPublished ||
    (mod.lockedViews?.includes("workflow") && !(managed && spec.managedStatuses?.length)) ||
    (!managed &&
      (!current.actions.includes("changeStatus") ||
        current.managedStatuses.length ||
        current.customActions.length ||
        ["workflowPolicy", "contextPolicy", "ruleLibrary", "scenarios", "recordScope"].some((property) =>
          Object.hasOwn(spec, property),
        ))) ||
    ["imports", "overrides", "schedule", "softDelete", "release", "existingTable"].some((property) =>
      Object.hasOwn(spec, property),
    ) ||
    current.fields.some((field) => field.numbering?.reserveUntil || field.numbering?.voidOn) ||
    current.statuses.some((status) => !/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(status)) ||
    current.statuses.join(",").length > 1024
  )
    reject(protectedGraph);

  const original = files.get(rel);
  const file = path.join(root, rel);
  if (fs.lstatSync(file).nlink !== 1) reject("Use a standalone module spec without hard links.");
  const bytes = input(graphFile);
  const changes = managed ? rules.proposal(snapshot, literal(decoder.decode(bytes)).value) : null;
  const transitions = managed ? changes.after.transitions : graph(bytes, current);
  const edits = {};
  if (!equal(current.transitions, transitions)) edits.transitions = transitions;
  if (managed && !equal(changes.before.workflowPolicy, changes.after.workflowPolicy))
    edits.workflowPolicy = changes.after.workflowPolicy;
  const next = { data: patch(original.data, spec, edits), mode: original.mode };
  const candidate = new Map(files).set(rel, next);
  const charge = require("../gui/source-budget")();
  for (const [name, entry] of candidate) charge(entry.data.length, name);
  const proposed = inspectSnapshot({ ...project }, candidate);
  const effective = proposed.modules.get(key);
  if (!equal(effective.transitions, transitions)) reject(invalid);
  if (managed && !equal(rules.document({ ...snapshot, current: effective }), changes.after))
    reject("The effective policy differs from this proposal. Review the original source.");
  await checkDeliveries(files, before.info.project, { ...mod, behavior: { ...mod.behavior, ...edits } });

  const preview = managed
    ? rules.review(snapshot, bytes, next, changes)
    : Object.entries(transitions)
        .map(([from, list]) => from + " → " + (list.join(", ") || "terminal"))
        .join("\n");
  const unchanged = managed ? !changes.changed : equal(current.transitions, transitions);
  function recheck() {
    // An identical clone has the same revision. Compare the root and the
    // snapshot's source identities as well before publishing the edit.
    const dir = fs.lstatSync(root, { bigint: true });
    if (!dir.isDirectory() || dir.dev !== folder.dev || dir.ino !== folder.ino) reject(stale);
    const latest = workspaceSummary(root);
    if (
      latest.revision !== revision ||
      latest.stamp !== stamp ||
      fs.lstatSync(file).nlink !== 1 ||
      !input(graphFile).equals(bytes)
    )
      reject(stale);
  }
  return {
    preview: managed ? preview : unchanged ? "No change to " + rel : "Would update " + rel + "\n" + preview,
    apply(approval) {
      if (managed && approval !== preview.approval) reject(stale);
      try {
        recheck();
      } catch {
        reject(stale);
      }
      if (unchanged) return managed ? { status: "unchanged", file: rel } : "No change to " + rel;
      const id = randomUUID();
      let backup;
      try {
        backup = commit(root, id, [{ rel, old: original, next }], undefined, recheck);
      } catch {
        reject(
          "Could not confirm the edit. Check the source and .kimepop/.gui-backups/" +
            id +
            " before retrying.",
        );
      }
      if (managed) return { status: "updated", file: rel, backup, requiresGeneration: true };
      return "Updated " + rel + "\nBackup " + backup + "\nRun kimepop generate to refresh the service.";
    },
  };
}

module.exports = async function setWorkflow(key, file, { dryRun, managed, approve }) {
  if (managed ? (dryRun ? approve !== undefined : !/^[a-f0-9]{64}$/.test(approve)) : approve !== undefined)
    reject("For a managed workflow use --managed with either --dry-run or --approve DIGEST.");
  let review;
  try {
    review = await prepare(process.cwd(), key, file, managed);
  } catch (error) {
    // Parser and filesystem diagnostics may include authored values or local paths.
    if (error instanceof WorkflowError) throw error;
    reject("Check the generated Node.js service, static module definitions and transition graph.");
  }
  const result = dryRun ? review.preview : review.apply(approve);
  console.log(managed ? JSON.stringify(result) : result);
};
module.exports.prepare = prepare;
module.exports.describe = (key, from, to) => {
  try {
    const snapshot = context(resolveProject().root, key);
    const data = snapshot.files.get(snapshot.source.rel).data;
    literal(staticNodeSpec(decoder.decode(data)).json);
    console.log(
      JSON.stringify(from === undefined ? rules.document(snapshot) : rules.edge(snapshot, from, to)),
    );
  } catch (error) {
    if (error instanceof WorkflowError) throw error;
    reject("Check the static module declaration and its workflow policy.");
  }
};
