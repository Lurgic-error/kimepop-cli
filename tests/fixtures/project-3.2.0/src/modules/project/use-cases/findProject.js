/**
 * Fetches one project by identifier.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildFindProject({
  projectRepository,
  assertCanAccessProject,
  enforcePolicy,
  handleServiceError,
}) {
  return async function findProject({ projectId, includeArchived = false, actor = null }) {
    try {
      const record = await projectRepository.findById(projectId, { includeArchived });
      await enforcePolicy(assertCanAccessProject(actor, record), "You may not access this project.");
      return record;
    } catch (error) {
      return handleServiceError(error, "Could not load the project");
    }
  };
};
