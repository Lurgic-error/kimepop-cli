const path = require("path");
const fs = require("fs");

const declaration = require("./moduleDeclaration");
const { serializeSpec, specFileBody } = require("../utils/spec");
const {
  assertRouteAvailable,
  resolveModule,
  findSpecFile,
  resolveSpec,
  forgetProjectCache,
  UserError,
} = require("../utils/project");
const { applySpec, assertReviewProtection } = require("./generate");
const { reportManifest, printNaming } = require("../utils/report");
const { applyProjectConfig } = require("./applyProjectConfig");
const { emitPermissionRegistry } = require("./emitPermissionRegistry");
const { refreshCrossModuleDerived } = require("./emitReferencedBy");

/**
 * `kimepop add-module <name> [--fields ...]`
 *
 * Writes the module spec, then generates everything from it. Re-running is
 * safe: derived files refresh, authored files are left alone.
 */
module.exports = async function addModule(moduleName, options = {}) {
  const project = resolveModule(moduleName);
  const { moduleDir } = project;

  if (options.junction !== undefined && (moduleName.includes("/") || fs.existsSync(moduleDir))) {
    throw new UserError("A junction requires a new module at the service root. Edit existing specs and run generate.");
  }
  const existingSpecPath = findSpecFile(moduleDir);
  if (existingSpecPath && !options.force) {
    throw new UserError(
      `Module "${moduleName}" already exists.\n` +
        `Edit ${path.relative(project.root, existingSpecPath)} and run \`kimepop generate ${moduleName}\` to re-apply it.`
    );
  }

  const rawSpec = await declaration(project, moduleName, options, existingSpecPath);
  const spec = resolveSpec({ moduleDir, rawSpec, project });
  assertReviewProtection(project, spec, true);
  if (!existingSpecPath) assertRouteAvailable(project, spec);
  printNaming(spec);

  const specPath =
    existingSpecPath ||
    path.join(moduleDir, `${spec.naming.camelSingular}.spec.js`);

  if (!existingSpecPath && !options.dryRun) {
    fs.mkdirSync(moduleDir, { recursive: true });
    fs.writeFileSync(specPath, serializeSpec(spec, { modulePath: moduleName }), "utf8");
  }
  // Generate from what the spec file says, not from the flags it was built
  // out of: serialisation fills in defaults (the permissive transitions
  // table), and generating from the pre-serialisation object left API.md and
  // the derived entity test disagreeing with the spec next to them.
  const appliedSpec = existingSpecPath ? rawSpec : specFileBody(spec);
  // The spec was resolved (and the project's spec cache filled) before it
  // existed; drop that so the registry and later resolutions see it.
  forgetProjectCache(project);

  const manifest = { written: [], skipped: [], overwritten: [], rerendered: [] };
  await applyProjectConfig({ root: project.root, dryRun: options.dryRun, manifest });

  const { manifest: specManifest } = await applySpec({
    moduleDir,
    rawSpec: appliedSpec,
    specPath,
    dryRun: options.dryRun,
    force: options.force,
    project,
  });

  manifest.written.push(...specManifest.written);
  manifest.skipped.push(...specManifest.skipped);
  manifest.overwritten.push(...specManifest.overwritten);
  manifest.rerendered.push(...(specManifest.rerendered || []));

  if (!existingSpecPath) {
    manifest.written.unshift(path.relative(project.root, specPath));
  }

  // A new module's refs change what other modules may delete or archive, so
  // their guard, its derived test and their API doc are refreshed now rather
  // than at some later `generate` (design §2).
  await refreshCrossModuleDerived(project, {
    dryRun: options.dryRun,
    manifest,
    skip: [moduleName],
  });

  // No-op on a project without IAM. On one that has it, a new module's
  // permissions must be folded into the registry immediately — otherwise
  // `kimepop doctor` reports it stale until a separate `kimepop generate`,
  // which is friction the staleness check was never meant to add to the
  // normal add-module workflow.
  await emitPermissionRegistry(project, { dryRun: options.dryRun, manifest });

  reportManifest({
    title: `Module "${moduleName}"`,
    manifest,
    dryRun: options.dryRun,
    next: [
      `Add fields to src/modules/${moduleName}/${spec.naming.camelSingular}.spec.js`,
      `Re-apply them with  kimepop generate ${moduleName}`,
      `npm run dev  — already mounted at /api/v1/${spec.routePath}`,
    ],
  });
};
