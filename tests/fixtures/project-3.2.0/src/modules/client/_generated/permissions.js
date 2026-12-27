/* kimepop:generated — do not edit.
   Derived from client.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Permission names for the Client module (§15.2).
 *
 * buildMakeRoutes maps each route to one of these via the policy file.
 * Ownership and scope rules (§15.3) live in the authored policy, not here.
 */
const permissions = Object.freeze({
  read: "client:read",
  create: "client:create",
  update: "client:update",
  archive: "client:archive",
  restore: "client:restore",
  delete: "client:delete",
  changeStatus: "client:changeStatus",
});

const ALL_PERMISSIONS = Object.freeze(Object.values(permissions));

module.exports = { permissions, ALL_PERMISSIONS };
