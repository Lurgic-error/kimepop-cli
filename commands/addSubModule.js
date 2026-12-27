const path = require("path");
const fs = require("fs");

const declaration = require("./moduleDeclaration");
const { serializeSpec, specFileBody } = require("../utils/spec");
const {
  assertRouteAvailable,
  resolveModule,
  findSpecFile,
  loadModuleSpec,
  resolveSpec,
  forgetProjectCache,
  assertSafeName,
  UserError,
} = require("../utils/project");
const { applySpec, assertReviewProtection } = require("./generate");
const { reportManifest, printNaming } = require("../utils/report");
const { applyProjectConfig } = require("./applyProjectConfig");
const { emitPermissionRegistry } = require("./emitPermissionRegistry");
const { refreshCrossModuleDerived } = require("./emitReferencedBy");

/**
 * `kimepop add-sub-module <module> <subModule>`
 *
 * Per §4.2, sub-modules are siblings inside the parent module — each with its
 * own entities, repositories, use cases and routes — not nested under
 * `use-cases/`. The parent's router mounts each one under its own path.
 */
module.exports = async function addSubModule(moduleName, subModuleName, options = {}) {
  const project = resolveModule(moduleName);
  assertSafeName(subModuleName, "Sub-module name");

  if (!fs.existsSync(project.moduleDir)) {
    throw new UserError(
      `Module "${moduleName}" not found. Run \`kimepop add-module ${moduleName}\` first.`
    );
  }

  const subModuleDir = path.join(project.moduleDir, subModuleName);
  const existingSpecPath = findSpecFile(subModuleDir);

  if (existingSpecPath && !options.force) {
    throw new UserError(
      `Sub-module "${subModuleName}" already exists under "${moduleName}".\n` +
        `Edit its spec and run \`kimepop generate ${moduleName}/${subModuleName}\` to re-apply it.`
    );
  }

  // The parent must have a spec: the sub-module's parent field, its route
  // path and its create use case's existence check all come from it.
  const parentSpec = loadModuleSpec(project, project.moduleDir);

  const rawSpec = await declaration(project, moduleName + "/" + subModuleName, options, existingSpecPath, parentSpec);
  const spec = resolveSpec({ moduleDir: subModuleDir, rawSpec, project });
  assertReviewProtection(project, spec, true);
  if (!existingSpecPath) assertRouteAvailable(project, spec);
  printNaming(spec);

  const specPath =
    existingSpecPath ||
    path.join(subModuleDir, `${spec.naming.camelSingular}.spec.js`);

  if (!existingSpecPath && !options.dryRun) {
    fs.mkdirSync(subModuleDir, { recursive: true });
    fs.writeFileSync(specPath, serializeSpec(spec, { modulePath: `${moduleName}/${subModuleName}` }), "utf8");
  }
  // Generate from what the spec file says (see addModule.js).
  const appliedSpec = existingSpecPath ? rawSpec : specFileBody(spec);
  // The spec was resolved (and the project's spec cache filled) before it
  // existed; drop that so the registry and later resolutions see it.
  forgetProjectCache(project);

  const manifest = { written: [], skipped: [], overwritten: [], rerendered: [] };
  await applyProjectConfig({ root: project.root, dryRun: options.dryRun, manifest });

  const { manifest: specManifest } = await applySpec({
    moduleDir: subModuleDir,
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

  // A sub-module references its parent, so the parent's guard, derived
  // reference test and API doc all change the moment this spec exists
  // (design §2).
  await refreshCrossModuleDerived(project, {
    dryRun: options.dryRun,
    manifest,
    skip: [`${moduleName}/${subModuleName}`],
  });

  // Same reasoning as add-module: a sub-module's permissions must be
  // folded into the registry immediately on a project that has IAM
  // installed, not left for a separate `kimepop generate`. No-op otherwise.
  await emitPermissionRegistry(project, { dryRun: options.dryRun, manifest });

  reportManifest({
    title: `Sub-module "${subModuleName}" in "${moduleName}"`,
    manifest,
    dryRun: options.dryRun,
    next: [
      `Mounted at /api/v1/${spec.routePath} — the parent module discovers sub-modules automatically`,
      `Add fields to src/modules/${moduleName}/${subModuleName}/${spec.naming.camelSingular}.spec.js`,
      `Re-apply them with  kimepop generate ${moduleName}/${subModuleName}`,
    ],
  });
};
