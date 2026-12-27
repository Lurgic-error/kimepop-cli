/**
 * Permanently deletes many projects. Restricted (§15.5).
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteProjects({
  deleteProject,
  handleServiceError,
}) {
  return async function deleteProjects({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const projectId of ids) {
        results.push(await deleteProject({ projectId, actor, reason, correlationId }));
      }
      return { deleted: true, deletedCount: results.length };
    } catch (error) {
      return handleServiceError(error, "Could not delete the projects");
    }
  };
};
