/**
 * Restores many milestones.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreMilestones({
  restoreMilestone,
  handleServiceError,
}) {
  return async function restoreMilestones({ ids, actor, correlationId = null }) {
    try {
      const results = [];
      for (const milestoneId of ids) {
        results.push(await restoreMilestone({ milestoneId, actor, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not restore the milestones");
    }
  };
};
