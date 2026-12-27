const { permissions, ALL_PERMISSIONS } = require("../_generated/permissions");
const { AuthorizationError } = require("../../../../core");

/**
 * Ownership and scope rules (§15.3).
 *
 * Permission names are derived from the spec. Contextual rules — "an officer
 * sees only their own records", "a director sees their directorate" — belong
 * here, never in a controller or use case.
 */
function assertCanAccessMilestone(actor, milestone) {
  // Example:
  //   if (actor.office && milestone.office !== actor.office) {
  //     throw new AuthorizationError("Outside your office's scope.");
  //   }
  return true;
}

module.exports = { permissions, ALL_PERMISSIONS, assertCanAccessMilestone };
