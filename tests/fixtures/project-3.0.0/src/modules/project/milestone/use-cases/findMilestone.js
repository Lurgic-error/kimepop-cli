/**
 * Fetches one milestone by identifier.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildFindMilestone({
  milestoneRepository,
  handleServiceError,
}) {
  return async function findMilestone({ milestoneId, includeArchived = false }) {
    try {
      return await milestoneRepository.findById(milestoneId, { includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not load the milestone");
    }
  };
};
