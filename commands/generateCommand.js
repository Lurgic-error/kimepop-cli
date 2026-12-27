const path = require("path");

const {
  resolveProject,
  indexStagedReferences,
  resolveModule,
  findSpecFile,
  loadSpec,
  discoverSpecModules,
  UserError,
} = require("../utils/project");
const { applySpec, assertReviewProtection } = require("./generate");
const { recordAuthored } = require("../utils/state");
const { reportManifest } = require("../utils/report");
const { applyProjectConfig } = require("./applyProjectConfig");
const { emitPermissionRegistry } = require("./emitPermissionRegistry");
const { refreshCrossModuleDerived } = require("./emitReferencedBy");

/**
 * `kimepop generate [module]`
 *
 * Re-applies one module's spec, or every module's when no name is given.
 * This is the command to run after editing a spec.
 */
module.exports = async function generateCommand(moduleName, options = {}) {
  const project = resolveProject();

  // Sub-modules are regenerated alongside their parent (§4.2), so a bare
  // `kimepop generate` covers the whole tree. Lives in utils/project.js so
  // the permission registry below can ask the same question about the
  // whole project without re-deriving it (CLAUDE.md's "one derivation, one
  // place").
  const names = moduleName
    ? [
        moduleName,
        ...discoverSpecModules(path.join(project.modulesDir, moduleName), moduleName),
      ]
    : discoverSpecModules(project.modulesDir);

  const combined = { written: [], skipped: [], overwritten: [], rerendered: [] };
  assertReviewProtection(project, null, true);

  // Project-level declarations first, and unconditionally: every model's
  // actor fields depend on them, and a project with no modules yet is still
  // a valid target for `kimepop generate` per docs/UPGRADING.md's
  // "declare it in kimepop.config.js and regenerate".
  await applyProjectConfig({
    root: project.root,
    dryRun: options.dryRun,
    manifest: combined,
  });

  if (!names.length) {
    if (options.quiet) return { generated: 0, manifest: combined };
    reportManifest({
      title: "Applied kimepop.config.js — no modules found yet",
      manifest: combined,
      dryRun: options.dryRun,
      next: ["kimepop add-module <name>  — create your first module"],
    });
    return { generated: 0, manifest: combined };
  }

  // The fresh worker has staged every spec and owns the directory exclusively.
  // No other call may assume source files stay unchanged across the loop.
  const batchWrites = options.fresh && !moduleName && !options.dryRun ? [] : undefined;
  if (batchWrites) indexStagedReferences(project);
  let generated = 0;

  for (const name of names) {
    const { moduleDir } = resolveModule(name, project);
    const specPath = findSpecFile(moduleDir);

    if (!specPath) {
      if (moduleName) {
        throw new UserError(
          `Module "${name}" has no spec file. Expected src/modules/${name}/<entity>.spec.js`
        );
      }
      continue;
    }

    const { manifest } = await applySpec({
      moduleDir,
      batchWrites,
      rawSpec: loadSpec(specPath),
      specPath,
      dryRun: options.dryRun,
      force: options.force,
      project,
    });

    combined.written.push(...manifest.written);
    combined.skipped.push(...manifest.skipped);
    combined.overwritten.push(...manifest.overwritten);
    combined.rerendered.push(...(manifest.rerendered || []));
    generated += 1;
  }

  if (batchWrites) recordAuthored(project.root, batchWrites);

  // Every module's referenced-by guard — and its derived reference test and
  // API doc — follows every spec in the project, so a targeted
  // `kimepop generate <oneModule>` refreshes the others too (design §2); the
  // modules generated above already wrote their own.
  await refreshCrossModuleDerived(project, {
    dryRun: options.dryRun,
    manifest: combined,
    skip: names,
  });

  // A no-op when IAM isn't installed — a project that never ran
  // `kimepop add-iam` gets nothing. Built from every spec in the project,
  // not just `names` above: a targeted `kimepop generate <oneModule>` must
  // not wipe every other module's permissions out of the registry.
  await emitPermissionRegistry(project, { dryRun: options.dryRun, manifest: combined });

  // `kimepop upgrade` reports its own summary instead of this one.
  if (options.quiet) return { generated, manifest: combined };

  reportManifest({
    title: `Generated ${generated} module${generated === 1 ? "" : "s"}`,
    manifest: combined,
    dryRun: options.dryRun,
    next: ["npm test  — runs the derived tests"],
  });
  return { generated, manifest: combined };
};
