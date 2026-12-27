/* kimepop:generated — do not edit.
   Derived from invoice.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Permission names for the Invoice module (§15.2).
 *
 * buildMakeRoutes maps each route to one of these via the policy file.
 * Ownership and scope rules (§15.3) live in the authored policy, not here.
 */
const permissions = Object.freeze({
  read: "invoice:read",
  create: "invoice:create",
  update: "invoice:update",
  archive: "invoice:archive",
  restore: "invoice:restore",
  delete: "invoice:delete",
  changeStatus: "invoice:changeStatus",
});

const ALL_PERMISSIONS = Object.freeze(Object.values(permissions));

module.exports = { permissions, ALL_PERMISSIONS };
