/**
 * Fetches one milestone by identifier.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildFindMilestone({
  milestoneRepository,
  assertCanAccessMilestone,
  enforcePolicy,
  handleServiceError,
}) {
  return async function findMilestone({ milestoneId, includeArchived = false, actor = null }) {
    try {
      const record = await milestoneRepository.findById(milestoneId, { includeArchived });
      await enforcePolicy(assertCanAccessMilestone(actor, record), "You may not access this milestone.");
      return record;
    } catch (error) {
      return handleServiceError(error, "Could not load the milestone");
    }
  };
};
