/* kimepop:generated — do not edit.
   Derived from project.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Permission names for the Project module (§15.2).
 *
 * buildMakeRoutes maps each route to one of these via the policy file.
 * Ownership and scope rules (§15.3) live in the authored policy, not here.
 */
const permissions = Object.freeze({
  read: "project:read",
  create: "project:create",
  update: "project:update",
  archive: "project:archive",
  restore: "project:restore",
  delete: "project:delete",
  changeStatus: "project:changeStatus",
});

const ALL_PERMISSIONS = Object.freeze(Object.values(permissions));

module.exports = { permissions, ALL_PERMISSIONS };
