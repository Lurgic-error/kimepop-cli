/* kimepop:generated — do not edit.
   Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Permission names for the Milestone module (§15.2).
 *
 * buildMakeRoutes maps each route to one of these via the policy file.
 * Ownership and scope rules (§15.3) live in the authored policy, not here.
 */
const permissions = Object.freeze({
  read: "milestone:read",
  create: "milestone:create",
  update: "milestone:update",
  archive: "milestone:archive",
  restore: "milestone:restore",
  delete: "milestone:delete",
});

const ALL_PERMISSIONS = Object.freeze(Object.values(permissions));

module.exports = { permissions, ALL_PERMISSIONS };
