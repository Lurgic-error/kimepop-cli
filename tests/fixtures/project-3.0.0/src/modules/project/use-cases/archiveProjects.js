/**
 * Archives many projects.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveProjects({
  archiveProject,
  handleServiceError,
}) {
  return async function archiveProjects({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const projectId of ids) {
        results.push(await archiveProject({ projectId, actor, reason, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not archive the projects");
    }
  };
};
