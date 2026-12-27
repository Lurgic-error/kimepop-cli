/** Emits the module's permission constants (§15.2). */
function generatePermissions(spec) {
  const { naming, permissions } = spec;

  const lines = Object.entries(permissions)
    .map(([action, permission]) => `  ${action}: ${JSON.stringify(permission)},`)
    .join("\n");

  return `/**
 * Permission names for the ${naming.singular} module (§15.2).
 *
 * buildMakeRoutes maps each route to one of these via the policy file.
 * Ownership and scope rules (§15.3) live in the authored policy, not here.
 */
const permissions = Object.freeze({
${lines}
});

const ALL_PERMISSIONS = Object.freeze(Object.values(permissions));

module.exports = { permissions, ALL_PERMISSIONS };
`;
}

module.exports = { generatePermissions };
