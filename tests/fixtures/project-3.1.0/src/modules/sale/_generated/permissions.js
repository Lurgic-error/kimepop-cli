/* kimepop:generated — do not edit.
   Derived from sale.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Permission names for the Sale module (§15.2).
 *
 * buildMakeRoutes maps each route to one of these via the policy file.
 * Ownership and scope rules (§15.3) live in the authored policy, not here.
 */
const permissions = Object.freeze({
  read: "sale:read",
  create: "sale:create",
  update: "sale:update",
  archive: "sale:archive",
  restore: "sale:restore",
  delete: "sale:delete",
});

const ALL_PERMISSIONS = Object.freeze(Object.values(permissions));

module.exports = { permissions, ALL_PERMISSIONS };
