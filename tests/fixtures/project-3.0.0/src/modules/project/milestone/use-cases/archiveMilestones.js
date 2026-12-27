/**
 * Archives many milestones.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveMilestones({
  archiveMilestone,
  handleServiceError,
}) {
  return async function archiveMilestones({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const milestoneId of ids) {
        results.push(await archiveMilestone({ milestoneId, actor, reason, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not archive the milestones");
    }
  };
};
