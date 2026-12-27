/**
 * Every permission the project defines, collected from the module specs.
 *
 * Roles are validated against this: a role granting a permission no module
 * defines is a `kimepop doctor` failure. That closes the usual RBAC rot,
 * where roles accumulate references to permissions that were renamed or
 * deleted and nobody notices until someone loses access.
 */

/**
 * The label the generated banner attributes this file to. It is derived
 * from every spec in the project rather than one, so — unlike a per-module
 * file, which names its own `<entity>.spec.js` — there is no single spec
 * path to point at. Shared by every emit site (`commands/generateCommand.js`,
 * `commands/addIam.js`, `commands/emitPermissionRegistry.js`) and by
 * `commands/doctor.js`'s in-memory comparison, so the banner text — and
 * therefore the byte-exact staleness check — cannot drift between them
 * (CLAUDE.md's "one derivation, one place").
 */
const REGISTRY_SOURCE_LABEL = "every module spec in src/modules";

function generatePermissionRegistry(specs = [], root) {
  if (root && require("node:fs").existsSync(
    require("node:path").join(root, "src/modules/auth/account-policy/assignments.js"))) {
    const { grantOperations } = require("../templates/presets/iam/auth/account-policy/assignments");
    specs = [...specs, { naming: { camelSingular: "user" }, permissions: grantOperations }];
  }
  if (root) specs = [...specs, ...require("../utils/consumerPermissions")(root).map(permission => ({
    naming: { camelSingular: permission.split(":")[0] }, permissions: { grant: permission },
  }))];
  if (root && specs.some(s => s.actions?.includes("find") && !["User","Role","Session"].includes(s.naming.singular))) {
    const routes = require("node:path").join(root, "src/core/builders/buildMakeRoutes.js");
    const fs = require("node:fs");
    const source = fs.existsSync(routes) && fs.readFileSync(routes, "utf8");
    if (source && source.includes("KIMEPOP_CONSOLE_AUDIT")) {
      const permissions = { audit: "console:audit" };
      if (source.includes('authorize("console:auditExport")')) permissions.auditExport = "console:auditExport";
      if (source.includes('authorize("console:listFiles")') &&
          specs.some(s => s.actions?.includes("find") && !["User","Role","Session"].includes(s.naming.singular) &&
            s.fields?.some(f => ["file","image","document"].includes(f.type)))) {
        permissions.listFiles = "console:listFiles";
        permissions.downloadFile = "console:downloadFile";
      }
      specs = [...specs, { naming: { camelSingular: "console" }, permissions }];
    }
  }
  const byModule = {};
  const all = new Set();

  for (const spec of specs) {
    const permissions = Object.values(spec.permissions || {});
    if (spec.workflowPolicy?.guards?.some(g => g.claimMinutes || g.decision || g.extraPermission || g.withinMinutes && g.escalation))
      permissions.push(...require("../gui/web/domain.mjs").reviewerGrants(spec.workflowPolicy));
    for (const field of spec.fields || []) {
      if (!field.classification) continue;
      if (field.readPermission) permissions.push(field.readPermission);
      permissions.push(field.writePermission);
    }
    if (!permissions.length) continue;

    // Two module specs can normalise to the same singular noun (e.g. a
    // top-level "asset" module and a nested "procurement/asset" one both
    // have naming.camelSingular === "asset"). ALL_PERMISSIONS is a union so
    // it is unaffected either way, but PERMISSIONS_BY_MODULE is keyed by
    // that name — overwriting on collision would silently drop the earlier
    // module's permissions, with the winner decided by filesystem read
    // order. Merge instead: union the two modules' permissions, sorted and
    // de-duplicated, so a name collision loses no data.
    const key = spec.naming.camelSingular;
    const merged = new Set([...(byModule[key] || []), ...permissions]);
    byModule[key] = [...merged].sort();

    for (const permission of permissions) all.add(permission);
  }

  const sortedModules = Object.keys(byModule).sort();
  const lines = sortedModules
    .map((name) => `  ${name}: ${JSON.stringify(byModule[name])},`)
    .join("\n");

  return `/**
 * Every permission this project defines, derived from the module specs.
 *
 * A role may only grant a permission listed here — \`kimepop doctor\`
 * enforces that. Re-run \`kimepop generate\` after adding a module.
 *
 * PERMISSIONS_BY_MODULE is keyed by each module's singular name. Two
 * modules that normalise to the same name (e.g. a nested sub-module sharing
 * its parent's noun) have their permissions merged into one sorted,
 * de-duplicated list rather than one overwriting the other.
 */
const PERMISSIONS_BY_MODULE = Object.freeze({
${lines}
});

const ALL_PERMISSIONS = Object.freeze(${JSON.stringify([...all].sort())});

module.exports = { ALL_PERMISSIONS, PERMISSIONS_BY_MODULE };
`;
}

module.exports = { generatePermissionRegistry, REGISTRY_SOURCE_LABEL };
