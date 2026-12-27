const { permissions, ALL_PERMISSIONS } = require("../_generated/permissions");
const { AuthorizationError } = require("../../../../core");

/**
 * Ownership and scope rules (§15.3).
 *
 * Permission names are derived from the spec. Contextual rules — "an officer
 * sees only their own records", "a director sees their directorate" — belong
 * here, never in a controller or use case.
 *
 * Called by every single-record use case right after it loads the record,
 * through core's enforcePolicy, which awaits the result (so the rule may be
 * async). Return true or false (a strict boolean), or throw; null/undefined allow.
 * Only `false` denies (403); a thrown error propagates (an AuthorizationError
 * answers 403). Build the result with Boolean(...) so a missing value becomes
 * false rather than null.
 *
 * @param actor — the caller's actor snapshot; null when a use case is invoked internally without one.
 * @param milestone — the stored record being read or changed.
 * @returns {boolean|Promise<boolean>} false to deny.
 */
function assertCanAccessMilestone(actor, milestone) {
  // Example — deny unless the record belongs to the caller's office:
  //   return Boolean(actor && actor.office && milestone.office === actor.office);
  // or throw for a specific message:
  //   if (milestone.office !== actor?.office) throw new AuthorizationError("Outside your office's scope.");
  return true; // kimepop:policy-stub — delete this line once a real rule is written.
}

module.exports = { permissions, ALL_PERMISSIONS, assertCanAccessMilestone };
