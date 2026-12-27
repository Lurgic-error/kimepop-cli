// Read only the declarations from the already approved service selection.
// The local CLI may report private paths and labels. Never forward raw output.
const { promisify, isDeepStrictEqual: equal } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const execute = promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const { checkedSnapshot } = require("./project");
const { eligible, visible } = require("./privacy-inventory");
const { graph, graphDot } = require("../commands/inspect");
const withGoDeclarations = require("./go-declarations");
const unavailable = () =>
  new UserError(
    "Could not verify the saved declarations. Check module names, references and routes in the local CLI. No graph was exported.",
  );

async function readGraph({ root, cli, files, sources, signal }) {
  if (!files.has("kimepop.json")) {
    const modules = require("../commands/privacy").inspectDeclarations({ root }, files);
    return graph(modules, false);
  }
  return withGoDeclarations({ root, cli, files, sources, signal }, async (binary, options) => {
    // Declared files normally create this directory. Go walks it even for
    // a new project that still has no declarations.
    if (!sources.size) {
      if (!fs.lstatSync(path.join(root, "internal", "modules")).isDirectory()) throw unavailable();
      fs.mkdirSync(path.join(options.cwd, "internal", "modules"), { recursive: true, mode: 0o700 });
    }
    const valid = JSON.parse((await execute(binary, ["validate", "--json"], options)).stdout);
    if (valid?.valid !== true) throw unavailable();
    const declared = JSON.parse((await execute(binary, ["graph"], { ...options, maxBuffer: 8 << 20 })).stdout);
    if (!equal(valid.modules, declared?.nodes)) throw unavailable();
    // Go's sorted empty map serializes as null. Accept that only when
    // both commands agree and the reviewed source really has no modules.
    if (!sources.size && declared.nodes === null) declared.nodes = [];
    return declared;
  });
}

function projectGraph(sources, { nodes, edges }) {
  if (!equal(nodes, [...sources.keys()].sort()) || !Array.isArray(edges) || edges.length > 32768)
    throw unavailable();
  const allowed = new Set();
  for (const key of nodes) {
    const source = sources.get(key);
    if (!eligible(source, key) || source.spec.recordScope || source.mod.behavior?.recordScope) continue;
    // A public child path must not name an excluded parent.
    if (key.includes("/") && !allowed.has(key.slice(0, key.lastIndexOf("/")))) continue;
    allowed.add(key);
  }
  const blocked = new Set();
  for (const edge of edges) {
    if (!sources.has(edge?.from) || !sources.has(edge.to) || typeof edge.field !== "string")
      throw unavailable();
    const field = visible(sources.get(edge.from), [edge.field]);
    if (!allowed.has(edge.from) || !allowed.has(edge.to) || !["ref", "polymorphicRef"].includes(field?.type))
      blocked.add(edge.from + "." + edge.field);
  }
  // An edge to a protected target withholds every alternative for that field.
  const exposed = edges.filter((e) => !blocked.has(e.from + "." + e.field));
  const dot = allowed.size ? graphDot({ nodes: [...allowed], edges: exposed }) + "\n" : null;
  if (dot && Buffer.byteLength(dot) > 2 << 20) throw unavailable();
  return {
    modules: allowed.size,
    relationships: exposed.length,
    omitted: allowed.size !== nodes.length || exposed.length !== edges.length,
    dot,
  };
}

module.exports = async function inspect({ root, cli, signal }, input) {
  if (!input || typeof input.revision !== "string" || Object.keys(input).length !== 1)
    throw new UserError("Validate the saved revision of one service.");
  const { revision } = input;
  const { files, sources } = checkedSnapshot(root, revision);
  if (sources.size > 512) throw new UserError("Use the local CLI to validate more than 512 modules.");
  let summary;
  try {
    const stop = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    const raw = await readGraph({ root, cli, files, sources, signal: stop });
    stop.throwIfAborted();
    summary = projectGraph(sources, raw);
  } catch {
    throw unavailable();
  }
  signal.throwIfAborted();
  checkedSnapshot(root, revision);
  return { revision, valid: true, ...summary };
};
