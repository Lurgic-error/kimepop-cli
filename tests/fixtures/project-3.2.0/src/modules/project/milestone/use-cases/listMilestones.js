/**
 * Lists milestones with pagination and filters.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildListMilestones({
  milestoneRepository,
  assertCanAccessMilestone,
  handleServiceError,
}) {
  return async function listMilestones({ filter, page, limit, sort, includeArchived, actor = null }) {
    try {
      // Row-level scoping by actor is not applied yet (roadmap phase 5); assertCanAccessMilestone guards single-record reads.
      return await milestoneRepository.findAll({ filter, page, limit, sort, includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not list milestones");
    }
  };
};
