/**
 * Archives many tasks.
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveTasks({
  archiveTask,
  handleServiceError,
}) {
  return async function archiveTasks({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const taskId of ids) {
        results.push(await archiveTask({ taskId, actor, reason, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not archive the tasks");
    }
  };
};
