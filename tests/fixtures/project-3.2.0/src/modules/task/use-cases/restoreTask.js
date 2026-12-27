/**
 * Returns an archived task to service.
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreTask({
  taskRepository,
  makeTask,
  eventsHandler,
  TaskEvents,
  makeEvent,
  assertCanAccessTask,
  enforcePolicy,
  handleServiceError,
}) {
  return async function restoreTask({ taskId, actor, correlationId = null }) {
    try {
      const previous = await taskRepository.findById(taskId, { includeArchived: true });
      await enforcePolicy(assertCanAccessTask(actor, previous), "You may not access this task.");
      const restoredEntity = makeTask(previous).restore(actor);

      const restored = await taskRepository.restoreById(taskId, restoredEntity.toObject());

      eventsHandler.publish(
        TaskEvents.RESTORED,
        makeEvent({
          eventName: TaskEvents.RESTORED,
          actor,
          entity: restored,
          previous,
          correlationId,
        })
      );

      return restored;
    } catch (error) {
      return handleServiceError(error, "Could not restore the task");
    }
  };
};
