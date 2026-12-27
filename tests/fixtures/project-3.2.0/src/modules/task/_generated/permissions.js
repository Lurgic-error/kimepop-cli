/* kimepop:generated — do not edit.
   Derived from task.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Permission names for the Task module (§15.2).
 *
 * buildMakeRoutes maps each route to one of these via the policy file.
 * Ownership and scope rules (§15.3) live in the authored policy, not here.
 */
const permissions = Object.freeze({
  read: "task:read",
  create: "task:create",
  update: "task:update",
  archive: "task:archive",
  restore: "task:restore",
  delete: "task:delete",
});

const ALL_PERMISSIONS = Object.freeze(Object.values(permissions));

module.exports = { permissions, ALL_PERMISSIONS };
