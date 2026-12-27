/**
 * Applies updates to many milestones, reusing the single-record use case so every rule holds.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateMilestones({
  updateMilestone,
  handleServiceError,
}) {
  return async function updateMilestones({ actor, items, correlationId = null }) {
    try {
      const results = [];
      for (const { milestoneId, ...changes } of items) {
        results.push(await updateMilestone({ milestoneId, actor, changes, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not update the milestones");
    }
  };
};
