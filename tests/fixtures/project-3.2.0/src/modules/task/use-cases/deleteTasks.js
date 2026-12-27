/**
 * Permanently deletes many tasks. Restricted (§15.5).
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteTasks({
  deleteTask,
  handleServiceError,
}) {
  return async function deleteTasks({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const taskId of ids) {
        results.push(await deleteTask({ taskId, actor, reason, correlationId }));
      }
      return { deleted: true, deletedCount: results.length };
    } catch (error) {
      return handleServiceError(error, "Could not delete the tasks");
    }
  };
};
