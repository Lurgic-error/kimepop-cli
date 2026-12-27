/**
 * Lists projects with pagination and filters.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildListProjects({
  projectRepository,
  handleServiceError,
}) {
  return async function listProjects({ filter, page, limit, sort, includeArchived }) {
    try {
      return await projectRepository.findAll({ filter, page, limit, sort, includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not list projects");
    }
  };
};
