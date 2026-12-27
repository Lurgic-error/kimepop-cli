const path = require("path");
const fs = require("fs");

const { collectModuleSpecs } = require("../utils/project");
const { writeGenerated, generatedBanner } = require("../utils/fs");
const {
  generatePermissionRegistry,
  REGISTRY_SOURCE_LABEL,
} = require("../generators/permissionRegistry");

/**
 * (Re)writes `src/modules/roles/_generated/permissions.registry.js` from
 * every module spec in the project.
 *
 * Shared by `generate`, `add-iam` and `add-module` so there is exactly one
 * place that decides when the registry gets (re)written and how it's built
 * — CLAUDE.md's "one derivation, one place". Before this existed,
 * `add-module` left the registry stale until a follow-up `kimepop generate`,
 * which is the staleness check doing its job against the normal workflow
 * instead of against a forgotten or hand-edited one.
 *
 * A no-op when IAM has not been installed (no `src/modules/roles`): the
 * registry is only meaningful once roles exist to validate against it.
 *
 * @returns {Promise<boolean>} whether the registry was (would be) written.
 */
async function emitPermissionRegistry(project, { dryRun = false, manifest } = {}) {
  const rolesDir = path.join(project.modulesDir, "roles");
  if (!fs.existsSync(rolesDir)) return false;

  await writeGenerated(
    path.join(rolesDir, "_generated", "permissions.registry.js"),
    generatedBanner("js", REGISTRY_SOURCE_LABEL) +
      generatePermissionRegistry(collectModuleSpecs(project, { resolveRefs: false }), project.root),
    { dryRun, root: project.root, manifest }
  );
  return true;
}

module.exports = { emitPermissionRegistry };
