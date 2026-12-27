/**
 * Applies updates to many tasks, reusing the single-record use case so every rule holds.
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateTasks({
  updateTask,
  handleServiceError,
}) {
  return async function updateTasks({ actor, items, correlationId = null }) {
    try {
      const results = [];
      for (const { taskId, ...changes } of items) {
        results.push(await updateTask({ taskId, actor, changes, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not update the tasks");
    }
  };
};
