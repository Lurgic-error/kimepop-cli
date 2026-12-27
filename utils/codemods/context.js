/**
 * What codemods know about a project: the kimepop version it records, and
 * every module directory with a spec — its nesting, its names and, where it
 * can be resolved, its spec.
 *
 * A spec is resolved by utils/project.js#loadModuleSpec, the loader generate
 * and doctor use, so a codemod sees a module exactly as the generators do
 * (CLAUDE.md — one derivation, one place). But a spec is never allowed to
 * throw here: this has to read a project *before* it is upgraded, where a
 * 3.0.0 sub-module spec has no `parent: true` field and so fails to load.
 * Such a spec is resolved as far as it can be by hand (tolerantSpec). Names
 * come from the raw spec (or, failing that, the spec file name), so a module
 * whose spec is broken still yields targets and is reported as a manual edit
 * rather than skipped.
 */

const path = require("path");

const {
  resolveProject,
  discoverSpecModules,
  findSpecFile,
  loadSpec,
  loadModuleSpec,
} = require("../project");
const { readState } = require("../state");
const { normalizeSpec } = require("../spec");
const { withPaths, routePathFor } = require("../modulePaths");
const { normalizeEntityName } = require("../../templates/core/utils/inflection");

function namingFor(raw, specPath) {
  try {
    if (raw && raw.name) {
      return normalizeEntityName(raw.name, { singular: raw.singular, plural: raw.plural });
    }
  } catch {
    // fall through to the file name
  }
  return normalizeEntityName(path.basename(specPath, ".spec.js"));
}

function tryLoadRaw(specPath) {
  try {
    const raw = loadSpec(specPath);
    return raw && typeof raw === "object" ? raw : null;
  } catch {
    return null;
  }
}

/**
 * For a spec loadModuleSpec refuses: resolves it the way resolveSpec does,
 * minus the refusal of a sub-module without a parent field. parentSpec and
 * routePath are attached by hand; custom actions' `uses` and ref targets are
 * not resolved. Null when the spec cannot be normalised at all.
 */
function tolerantSpec(raw, depth, parent, modulePath) {
  if (!raw) return null;
  try {
    // The module path is what gives every ref field its `target` — a parent
    // field's especially, which is only the `__parent__` placeholder until
    // it is resolved (utils/references.js). Without it a codemod could not
    // tell what a module refers to, or what refers back.
    const spec = normalizeSpec(raw, { modulePath });
    const parentSpec = depth > 0 ? parent?.spec || null : null;
    if (depth > 0 && !parentSpec) return null;
    const routePath = routePathFor(spec, parentSpec);
    return Object.freeze({ ...withPaths(spec, depth), modulePath, parentSpec, routePath });
  } catch {
    return null;
  }
}

/** The spec as generate and doctor load it, else as much of it as resolves. */
function specFor(project, { dir, raw, depth, parent, name }) {
  try {
    return loadModuleSpec(project, dir);
  } catch {
    return tolerantSpec(raw, depth, parent, name);
  }
}

function buildContext(root) {
  const project = resolveProject(root);
  const byName = new Map();
  const modules = [];

  // discoverSpecModules lists a parent before its children, so a sub-module
  // can always find its parent's entry already built.
  for (const name of discoverSpecModules(project.modulesDir)) {
    const segments = name.split("/");
    const dir = path.join(project.modulesDir, ...segments);
    const depth = segments.length - 1;
    const specPath = findSpecFile(dir);
    const raw = tryLoadRaw(specPath);
    const parent = depth > 0 ? byName.get(segments.slice(0, -1).join("/")) || null : null;

    const entry = {
      name,
      dir,
      depth,
      folder: segments[segments.length - 1],
      specPath,
      raw,
      naming: namingFor(raw, specPath),
      parent,
    };
    entry.spec = specFor(project, entry);
    byName.set(name, entry);
    modules.push(entry);
  }

  // What the project was created with or last upgraded to; undefined for a
  // project kimepop 3.0.0 wrote, which recorded no state.
  return { project, modules, kimepopVersion: readState(project.root).kimepopVersion };
}

module.exports = { buildContext };
