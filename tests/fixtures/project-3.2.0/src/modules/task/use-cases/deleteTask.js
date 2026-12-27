/**
 * Permanently deletes a task. Restricted (§15.5) — prefer archiveTask.
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteTask({
  taskRepository,
  makeTask,
  eventsHandler,
  TaskEvents,
  makeEvent,
  assertCanAccessTask,
  enforcePolicy,
  handleServiceError,
}) {
  return async function deleteTask({ taskId, actor, reason, correlationId = null }) {
    try {
      // Read first so the audit record captures what was destroyed.
      const previous = await taskRepository.findById(taskId, { includeArchived: true });
      await enforcePolicy(assertCanAccessTask(actor, previous), "You may not access this task.");
      const result = await taskRepository.deleteById(taskId);

      eventsHandler.publish(
        TaskEvents.DELETED,
        makeEvent({
          eventName: TaskEvents.DELETED,
          actor,
          entity: null,
          previous,
          reason,
          correlationId,
        })
      );

      return result;
    } catch (error) {
      return handleServiceError(error, "Could not delete the task");
    }
  };
};
