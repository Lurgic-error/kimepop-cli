const path = require("path");

const { discoverSpecModules, findSpecFile, loadSpec } = require("../utils/project");
const { writeGenerated, generatedBanner } = require("../utils/fs");
const { generateReferencedBy } = require("../generators/references");
const { generateReferencesTest } = require("../generators/tests");
const { generateApiDoc } = require("../generators/docs");

/**
 * The derived files that are *not* a function of their own module's spec
 * alone: each reads `spec.referencedBy`, which lists the refs other modules
 * point at this one (design §2/§3).
 *
 *   `_generated/referencedBy.js`         the guard itself
 *   `tests/_generated/references.test.js` its derived test
 *   `docs/API.md`                        the "Referenced by" table
 *
 * Adding `project: "ref(project)!"` to task.spec.js changes all three of
 * project's, so a command that regenerates only task must still refresh
 * them — exactly as `add-module` refreshes the permission registry
 * (commands/emitPermissionRegistry.js) for the same reason. They are listed
 * here once so `applySpec` (for the module it is applying) and
 * `refreshCrossModuleDerived` (for every other module) cannot disagree about what
 * has to be rewritten, and so `kimepop doctor` can check the same set for
 * staleness (CLAUDE.md — one derivation, one place).
 */
const CROSS_MODULE_DERIVED = Object.freeze([
  Object.freeze({
    relative: "_generated/referencedBy.js",
    style: "js",
    generate: generateReferencedBy,
  }),
  Object.freeze({
    relative: "tests/_generated/references.test.js",
    style: "js",
    generate: generateReferencesTest,
  }),
  Object.freeze({ relative: "docs/API.md", style: "md", generate: generateApiDoc }),
]);

/** Writes the three files above for one module. */
async function writeCrossModuleDerived(
  spec,
  { moduleDir, specBasename, root, dryRun = false, manifest }
) {
  for (const { relative, style, generate } of CROSS_MODULE_DERIVED) {
    await writeGenerated(
      path.join(moduleDir, ...relative.split("/")),
      generatedBanner(style, specBasename) + generate(spec),
      { dryRun, root, manifest }
    );
  }
}

/**
 * (Re)applies every other module's own spec — not just the guard, its
 * derived test and docs/API.md, but the whole of `applySpec` (design §2 /
 * task 7 IMPORTANT 3): a ref this module gained (or lost) can leave a
 * sibling's referencedBy-driven guard call missing from its own
 * archive/delete use cases, or a new ref on this module leave a sibling's
 * create/update without `resolveReferences`, in exactly the files
 * `commands/generate.js`'s `rewritableFileGroups` re-renders — but only
 * `applySpec`, not a direct rewrite of the three cross-module files, ever
 * reaches that loop for a module other than the one the caller applied.
 * Calling it here, once, is the same "one derivation, one place" reasoning
 * CLAUDE.md gives for `utils/modulePaths.js`: a second, narrower path to
 * the same files (rewrite just the three cross-module ones) would silently
 * diverge from what `kimepop generate <thatModule>` does the moment either
 * one changes.
 *
 * `skip` names the modules the caller has just applied itself (applySpec
 * writes these files too), so their manifest entries are not duplicated.
 *
 * Sibling files are counted into `manifest.refreshedSiblings`, not merged
 * into `manifest.written`/`overwritten`/`skipped` themselves: a full
 * `applySpec` per sibling means every one of *its* derived files (schema,
 * validators, every `tests/_generated/*`, its own OpenAPI document — the
 * full list `applySpec` always rewrites) lands in that sibling's manifest
 * too, not just the three cross-module ones this function used to write
 * directly. Merging all of that flat into the caller's own manifest turned
 * "regenerated" from `list()`'s (utils/report.js) roughly one line per file
 * the user actually asked to touch into one line per file *any* sibling
 * happened to also rewrite — on an 11-module project, adding one module
 * went from ~51 such lines to ~267, most of them modules the command was
 * never about. `reportManifest` prints `refreshedSiblings` as a single
 * summary line instead.
 *
 * @returns {Promise<number>} how many modules were (would be) refreshed.
 */
async function refreshCrossModuleDerived(project, { dryRun = false, manifest, skip = [] } = {}) {
  // Lazy: commands/generate.js requires writeCrossModuleDerived from this
  // file, so a top-level require of applySpec here would be circular.
  const { applySpec } = require("./generate");
  const skipped = new Set(skip);
  let refreshed = 0;

  const summary = manifest
    ? (manifest.refreshedSiblings ||= {
        modules: 0,
        written: 0,
        overwritten: 0,
        skipped: 0,
        rerendered: 0,
      })
    : null;

  for (const modulePath of discoverSpecModules(project.modulesDir)) {
    if (skipped.has(modulePath)) continue;
    const moduleDir = path.join(project.modulesDir, ...modulePath.split("/"));
    const specPath = findSpecFile(moduleDir);
    if (!specPath) continue;

    let subManifest;
    try {
      ({ manifest: subManifest } = await applySpec({
        moduleDir,
        rawSpec: loadSpec(specPath),
        specPath,
        dryRun,
        project,
        // This module wasn't asked for — only its derived files and its
        // reference-wiring group need to stay current (applySpec's own
        // doc comment on skipAuthoredScaffold explains why).
        skipAuthoredScaffold: true,
      }));
    } catch {
      // Does not resolve — not this function's job to report; doctor (and
      // the "Spec is invalid" branch of its module walk) already does, on
      // its own terms, without aborting every other module's refresh.
      continue;
    }

    if (summary) {
      summary.modules += 1;
      summary.written += subManifest.written.length;
      summary.overwritten += subManifest.overwritten.length;
      summary.skipped += subManifest.skipped.length;
      summary.rerendered += (subManifest.rerendered || []).length;
    }
    refreshed += 1;
  }

  return refreshed;
}

module.exports = { refreshCrossModuleDerived, writeCrossModuleDerived, CROSS_MODULE_DERIVED };
