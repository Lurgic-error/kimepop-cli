/**
 * Fetches one project by identifier.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildFindProject({
  projectRepository,
  handleServiceError,
}) {
  return async function findProject({ projectId, includeArchived = false }) {
    try {
      return await projectRepository.findById(projectId, { includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not load the project");
    }
  };
};
