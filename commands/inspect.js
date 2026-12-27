const path = require("node:path");
const { UserError, resolveProject, loadModuleSpec, MODULE_NAME_PATTERN } = require("../utils/project");
const { inspectionFiles } = require("../gui/project");
const { readStaticNodeSpec } = require("../gui/source-inspector");
const { routeEntries } = require("../generators/docs");
const { version } = require("../package.json");

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// All commands inspect one local source snapshot. Neither DB credentials nor
// the generated project's JS, including imported references, are needed.
function inspectProject(roleSeed) {
  const project = resolveProject();
  const files = inspectionFiles(project.root, { roleSeed });
  return inspectSnapshot(project, files, roleSeed);
}

function inspectSnapshot(project, files, roleSeed) {
  let pkg;
  try {
    pkg = JSON.parse(files.get("package.json").data);
  } catch {
    throw new UserError("Expected a generated Node.js project with a valid package.json.");
  }
  const database = pkg?.kimepop?.database ?? "mongodb";
  if (
    typeof pkg?.name !== "string" ||
    !pkg.name ||
    !["mongodb", "postgres", "mysql", "sqlite"].includes(database)
  )
    throw new UserError("Check the project name and database in package.json.");

  const declarations = new Set();
  const byFile = new Map();
  for (const [rel, file] of files) {
    if (!rel.startsWith("src/modules/") || !/\.spec\.(js|json|ya?ml)$/.test(rel)) continue;
    const key = path.posix.dirname(rel.slice("src/modules/".length));
    if (!rel.endsWith(".spec.js") || !key.split("/").every((s) => MODULE_NAME_PATTERN.test(s)))
      throw new UserError("Expected a .spec.js in a named Node.js module directory.");
    if (declarations.has(key)) throw new UserError("Multiple specs found in module " + key + ".");
    const { spec } = readStaticNodeSpec(key, file.data.toString("utf8"));
    if (roleSeed) require("./inspectPermissions").checkDeclaration(spec);
    declarations.add(key);
    byFile.set(path.join(project.root, rel), spec);
  }
  project.readSpec = (file) => {
    if (!byFile.has(file))
      throw new UserError("Source files changed during inspection. Run the command again.");
    return byFile.get(file);
  };
  const keys = [...declarations].sort();
  const modules = new Map();
  const mounts = new Map();
  for (const key of keys) {
    const moduleDir = path.join(project.modulesDir, key);
    let spec;
    try {
      spec = loadModuleSpec(project, moduleDir);
    } catch (error) {
      // The normal spec diagnostic may include an authored literal. Keep it
      // out of permission reports and their captured error streams.
      if (roleSeed) throw new UserError("Check the static module declaration for " + key + " and its references.");
      throw error;
    }
    const mount = spec.routePath.toLowerCase().replace(/^\/+|\/+$/g, "");
    if (mounts.has(mount))
      throw new UserError("Duplicate route mount for " + key + " and " + mounts.get(mount) + ".");
    mounts.set(mount, key);
    modules.set(key, spec);
  }
  const iam = ["users", "roles", "sessions"].every((key) => modules.get(key)?.domain === "iam");
  return {
    info: { project: pkg.name, database, enterprise: false, iam, modules: keys, generator: version },
    modules,
    seed: files.get("src/modules/roles/seed/roles.json")?.data,
  };
}

function graph(modules, dot) {
  const nodes = [...modules.keys()];
  const edges = [];
  for (const [from, spec] of modules) {
    for (const f of [...spec.fields].sort((a, b) => compare(a.name, b.name))) {
      const targets = f.parent ? [path.posix.dirname(from)] : f.type === "ref" ? [f.target] : f.targets || [];
      for (const to of [...targets].sort()) {
        if (!modules.has(to)) throw new UserError("Missing target for " + from + "." + f.name + ".");
        edges.push({ from, field: f.name, to });
      }
    }
  }
  if (!dot) return { nodes, edges };
  return graphDot({ nodes, edges });
}

function graphDot({ nodes, edges }) {
  const q = JSON.stringify;
  return [
    "digraph modules {",
    ...nodes.map((n) => "  " + q(n) + ";"),
    ...edges.map((e) => "  " + q(e.from) + " -> " + q(e.to) + " [label=" + q(e.field) + "];"),
    "}",
  ].join("\n");
}

function workflow(modules, key, from, to) {
  const spec = modules.get(key);
  if (!spec?.statuses) throw new UserError("Expected a module with statuses.");
  const { initialStatus: initial, statuses, transitions, managedStatuses } = spec;
  if (from === undefined)
    return { initial, statuses, transitions, managed: managedStatuses.length ? managedStatuses : null };
  if (
    !statuses.includes(from) ||
    !statuses.includes(to) ||
    (from !== to && transitions && !transitions[from]?.includes(to))
  )
    throw new UserError("Transition absent from this module’s graph.");
  return "transition exists in graph";
}

module.exports = function inspect(command, ...args) {
  const { info, modules, seed } = inspectProject(command === "permissions");
  let result;
  switch (command) {
    case "inspect":
      result = info;
      break;
    case "validate":
      result = { valid: true, modules: info.modules };
      break;
    case "graph":
      result = graph(modules, args[0].dot);
      break;
    case "routes":
      result = [...modules].flatMap(([module, spec]) =>
        routeEntries(spec).map(({ method, path, action, permission }) => ({
          module,
          method,
          path,
          action,
          permission,
        })),
      );
      break;
    case "permissions":
      result = require("./inspectPermissions").inspect(modules, info.iam, seed, ...args);
      break;
    case "workflow":
      result = workflow(modules, ...args);
      break;
    default:
      throw new UserError("Unknown inspection command.");
  }
  console.log(typeof result === "string" ? result : JSON.stringify(result));
};
module.exports.inspectSnapshot = inspectSnapshot;
module.exports.graph = graph;
module.exports.graphDot = graphDot;
