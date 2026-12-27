const path = require("path");

/**
 * How a module reaches src/core, given how deeply it is nested.
 *
 * A module lives at src/modules/<name>; a sub-module one level deeper. Files
 * one folder inside the module (entities/, models/, _generated/) climb out of
 * the module, out of modules/ and out of src/ — plus one level per nesting
 * step. Test files sit one folder deeper again.
 *
 * This lives in one place because both the generator and `kimepop doctor`
 * need the same answer: doctor re-runs the generators to detect drift, and if
 * it computed these paths differently every module would look stale.
 */
function corePaths(depth = 0) {
  const up = (levels) => "../".repeat(levels);
  return {
    corePath: `${up(3 + depth)}core`,
    coreTestPath: `${up(4 + depth)}core`,
    // From a first-level module folder (_generated/) up to src/modules, so
    // `${modulesPath}<module path>` reaches another module.
    modulesPath: up(2 + depth),
    // From a first-level module folder to src/db (the project's connection).
    dbPath: `${up(3 + depth)}db`,
  };
}

/** Depth of a module directory relative to src/modules (0 for a top module). */
function depthOf(moduleDir, modulesDir) {
  const relative = path.relative(modulesDir, moduleDir);
  if (!relative || relative.startsWith("..")) return 0;
  return relative.split(path.sep).length - 1;
}

/** Attaches the path fields the generators interpolate into requires. */
function withPaths(spec, depth = 0) {
  return Object.freeze({ ...spec, ...corePaths(depth) });
}

/**
 * Where a module is mounted below the API prefix, given its parent's resolved
 * spec (null for a top-level module): the parent's route path followed by the
 * module's basePath, e.g. "projects/milestones". Resolving a spec
 * (utils/project.js) and the codemod context both derive it here.
 */
function routePathFor(spec, parentSpec) {
  return parentSpec ? `${parentSpec.routePath}/${spec.basePath}` : spec.basePath;
}

/**
 * The URL segment a module is mounted at below the API prefix, e.g.
 * "projects/milestones" for a sub-module.
 *
 * utils/project.js#resolveSpec attaches `routePath` to every spec a command
 * loads. A generator handed a bare normalised spec (the generators' own unit
 * tests) can only be a top-level module, whose route path is its basePath; a
 * sub-module spec without a resolved routePath would document the wrong URL,
 * so it is refused rather than guessed.
 */
function routePathOf(spec) {
  if (spec.routePath) return spec.routePath;
  if (spec.parentField) {
    const { SpecError } = require("./spec");
    throw new SpecError(
      `${spec.naming.camelSingular}.spec.js is a sub-module spec but was not resolved against its parent; load it with utils/project.js#loadModuleSpec.`
    );
  }
  return spec.basePath;
}

module.exports = { corePaths, depthOf, withPaths, routePathFor, routePathOf };
