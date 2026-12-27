/**
 * Fetches one task by identifier.
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildFindTask({
  taskRepository,
  assertCanAccessTask,
  enforcePolicy,
  handleServiceError,
}) {
  return async function findTask({ taskId, includeArchived = false, actor = null }) {
    try {
      const record = await taskRepository.findById(taskId, { includeArchived });
      await enforcePolicy(assertCanAccessTask(actor, record), "You may not access this task.");
      return record;
    } catch (error) {
      return handleServiceError(error, "Could not load the task");
    }
  };
};
