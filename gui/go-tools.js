// A report receives only the selected source revision. Document refresh is a
// reviewed source operation. Both invoke the installed Go CLI in private
// scratch space, with a bounded lifetime and no production environment.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual: same, promisify } = require("node:util");
const execute = promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const { hashContent } = require("../utils/state");
const { put } = require("./source-files");
const declarations = require("./go-declarations");
const stateFile = ".kimepop/state.json";
const artifacts = [
  "docs/API.md",
  "internal/modules/openapi.json",
  "docs/_generated/KIMEPOP.md",
  "docs/_generated/GUI.md",
];
const allowed = [stateFile, ...artifacts];
const version = (value) =>
  typeof value === "string" && /^v?\d+\.\d+\.\d+(?:[-+][a-z0-9.+-]+)?$/i.test(value) && value.length <= 64;
const relative = (value) =>
  typeof value === "string" &&
  value.length < 512 &&
  value.split("/").every((s) => s !== "." && s !== ".." && /^[a-z0-9_.-]+$/i.test(s)) &&
  !/(?:^|\/)\.env(?:$|\.(?!example$))|\.(?:pem|key|p12|pfx|sqlite|db)$/i.test(value);
const invalid = () =>
  new UserError("Check the tracked ownership record and the installed Go CLI. No files changed.");

function stateOf(file) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(file.data);
    const state = JSON.parse(text);
    if (!state.authored || (state.kimepopVersion != null && !version(state.kimepopVersion))) throw invalid();
    // Only flat maps of local paths to content hashes are legitimate. Reject
    // duplicate (including escaped) keys before comparing either snapshot.
    let total = Object.keys(state).length;
    for (const [key, map] of Object.entries(state)) {
      if (key === "kimepopVersion") continue;
      if (
        !["work", "authored", "documentation"].includes(key) ||
        !map ||
        typeof map !== "object" ||
        Array.isArray(map)
      )
        throw invalid();
      total += Object.keys(map).length;
      for (const [rel, digest] of Object.entries(map)) {
        if (
          !relative(rel) ||
          typeof digest !== "string" ||
          !/^[a-f0-9]{64}$/.test(digest) ||
          (key === "documentation" && !artifacts.includes(rel)) ||
          (key === "authored" && artifacts.includes(rel))
        )
          throw invalid();
      }
    }
    if (text.match(/"(?:[^"\\]|\\.)*"\s*:/gu)?.length !== total) throw invalid();
    return state;
  } catch {
    throw invalid();
  }
}

// Regeneration may update document hashes but cannot change any other
// ownership metadata. Recompute the hashes from the *actual* staged bytes.
function verifyDocumentation(files, changes) {
  const replacements = new Map(changes.map(({ rel, next }) => [rel, next]));
  const before = files.get(stateFile);
  const after = replacements.get(stateFile) || before;
  const { documentation: previous = {}, ...history } = stateOf(before);
  const { documentation, ...updated } = stateOf(after);
  if (!same(history, updated) || Object.keys(documentation || {}).length !== artifacts.length)
    throw invalid();
  for (const name of artifacts) {
    const old = files.get(name),
      next = replacements.get(name) || old;
    if (!next || documentation[name] !== hashContent(next.data)) throw invalid();
    if (
      old &&
      !old.data.equals(next.data) &&
      previous[name] !== hashContent(old.data) &&
      hashContent(old.data) !== documentation[name]
    )
      throw new UserError("Preserve local changes to " + name + " before refreshing documentation.");
  }
  return true;
}

async function docs(context) {
  const { files } = context;
  return declarations(context, async (binary, options) => {
    const { cwd } = options;
    stateOf(files.get(stateFile));
    for (const rel of allowed) if (files.has(rel)) put(cwd, rel, { ...files.get(rel), mode: 0o600 });
    async function run(dry) {
      try {
        const { stdout } = await execute(binary, ["--offline", "docs", ...(dry ? ["--dry-run"] : [])], {
          ...options,
          timeout: 30000,
        });
        return stdout.trim().split(/\r?\n/).filter(Boolean).sort();
      } catch {
        throw new UserError(
          "Check the saved declarations and preserve edited or untracked documents before refreshing. No files changed.",
        );
      }
    }
    const preview = await run(true),
      result = await run(false);
    let remaining = 32 << 20;
    const changes = [];
    for (const rel of allowed) {
      const file = path.join(cwd, rel);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || (remaining -= stat.size) < 0) throw invalid();
      const old = files.get(rel),
        data = fs.readFileSync(file);
      if (!data.equals(old?.data ?? Buffer.alloc(0)))
        changes.push({ rel, old, next: { mode: old?.mode ?? 0o644, data } });
    }
    const paths = changes.map(({ old, rel }) => (old ? "update " : "create ") + rel).sort();
    if (
      !same(paths, result) ||
      !same(
        paths.map((s) => "would " + s),
        preview,
      )
    )
      throw invalid();
    verifyDocumentation(files, changes);
    return changes;
  });
}

async function upgradeReport({ root, cli, signal }, input) {
  if (!input || typeof input.revision !== "string" || Object.keys(input).length !== 1)
    throw new UserError("Review one saved Go revision at a time.");
  const { revision } = input;
  const { checkedSnapshot } = require("./project");
  const { files, sources } = checkedSnapshot(root, revision);
  if (!files.has("kimepop.json"))
    throw new UserError("Open a saved Go service to check framework compatibility.");
  const metadata = stateOf(files.get(stateFile));
  if ([...sources.values()].some(({ spec }) => spec.imports?.length || spec.overrides?.length))
    throw new UserError("Use the Go CLI for imported declarations or extensions.");
  const value = await declarations.withPrivateGo({ root, cli, signal }, async (binary, options) => {
    for (const [rel, entry] of files) put(options.cwd, rel, { data: entry.data, mode: 0o600 });
    try {
      const { stdout } = await execute(binary, ["upgrade", "--report"], {
        ...options,
        timeout: 60000,
        maxBuffer: 4 << 20,
      });
      return JSON.parse(stdout);
    } catch {
      throw new UserError(
        "The Go CLI could not assess this upgrade. Check the saved service with Run doctor. No files changed.",
      );
    }
  });
  const { current, target, authored, changes } = value || {};
  if (
    current !== (metadata.kimepopVersion || "") ||
    !version(target) ||
    !Array.isArray(authored) ||
    !Array.isArray(changes) ||
    authored.length + changes.length > 32768 ||
    new Set(changes).size !== changes.length
  )
    throw invalid();
  const expected = Object.keys(metadata.authored)
    .filter((rel) => !files.has(rel) || hashContent(files.get(rel).data) !== metadata.authored[rel])
    .sort();
  if (!same(authored, expected)) throw invalid();
  for (const item of changes) {
    const [, action, rel] =
      (typeof item === "string" && /^would (create|update|remove) (.+)$/.exec(item)) || [];
    if (!relative(rel) || (action === "create") === files.has(rel)) throw invalid();
  }
  signal?.throwIfAborted();
  checkedSnapshot(root, revision);
  return { revision, current, target, authored, changes };
}
module.exports = { docs, verifyDocumentation, upgradeReport };
