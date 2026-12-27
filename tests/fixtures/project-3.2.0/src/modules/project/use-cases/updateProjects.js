/**
 * Applies updates to many projects, reusing the single-record use case so every rule holds.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateProjects({
  updateProject,
  handleServiceError,
}) {
  return async function updateProjects({ actor, items, correlationId = null }) {
    try {
      const results = [];
      for (const { projectId, ...changes } of items) {
        results.push(await updateProject({ projectId, actor, changes, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not update the projects");
    }
  };
};
