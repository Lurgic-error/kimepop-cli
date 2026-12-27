/**
 * Restores many projects.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreProjects({
  restoreProject,
  handleServiceError,
}) {
  return async function restoreProjects({ ids, actor, correlationId = null }) {
    try {
      const results = [];
      for (const projectId of ids) {
        results.push(await restoreProject({ projectId, actor, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not restore the projects");
    }
  };
};
