/**
 * Permanently deletes many milestones. Restricted (§15.5).
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteMilestones({
  deleteMilestone,
  handleServiceError,
}) {
  return async function deleteMilestones({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const milestoneId of ids) {
        results.push(await deleteMilestone({ milestoneId, actor, reason, correlationId }));
      }
      return { deleted: true, deletedCount: results.length };
    } catch (error) {
      return handleServiceError(error, "Could not delete the milestones");
    }
  };
};
