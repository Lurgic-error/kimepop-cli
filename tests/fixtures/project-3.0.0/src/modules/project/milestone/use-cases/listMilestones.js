/**
 * Lists milestones with pagination and filters.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildListMilestones({
  milestoneRepository,
  handleServiceError,
}) {
  return async function listMilestones({ filter, page, limit, sort, includeArchived }) {
    try {
      return await milestoneRepository.findAll({ filter, page, limit, sort, includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not list milestones");
    }
  };
};
