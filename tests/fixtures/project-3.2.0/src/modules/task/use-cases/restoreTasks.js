/**
 * Restores many tasks.
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreTasks({
  restoreTask,
  handleServiceError,
}) {
  return async function restoreTasks({ ids, actor, correlationId = null }) {
    try {
      const results = [];
      for (const taskId of ids) {
        results.push(await restoreTask({ taskId, actor, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not restore the tasks");
    }
  };
};
