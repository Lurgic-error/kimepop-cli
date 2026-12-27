/**
 * Lists projects with pagination and filters.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildListProjects({
  projectRepository,
  assertCanAccessProject,
  handleServiceError,
}) {
  return async function listProjects({ filter, page, limit, sort, includeArchived, actor = null }) {
    try {
      // Row-level scoping by actor is not applied yet (roadmap phase 5); assertCanAccessProject guards single-record reads.
      return await projectRepository.findAll({ filter, page, limit, sort, includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not list projects");
    }
  };
};
