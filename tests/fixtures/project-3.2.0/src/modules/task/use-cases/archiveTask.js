/**
 * Archives a task (§24 — preserve rather than delete).
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveTask({
  taskRepository,
  makeTask,
  eventsHandler,
  TaskEvents,
  makeEvent,
  assertCanAccessTask,
  enforcePolicy,
  handleServiceError,
}) {
  return async function archiveTask({ taskId, actor, reason, correlationId = null }) {
    try {
      const previous = await taskRepository.findById(taskId);
      await enforcePolicy(assertCanAccessTask(actor, previous), "You may not access this task.");
      const archivedEntity = makeTask(previous).archive(actor, reason);

      const archived = await taskRepository.archiveById(taskId, archivedEntity.toObject(), {
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        TaskEvents.ARCHIVED,
        makeEvent({
          eventName: TaskEvents.ARCHIVED,
          actor,
          entity: archived,
          previous,
          reason,
          correlationId,
        })
      );

      return archived;
    } catch (error) {
      return handleServiceError(error, "Could not archive the task");
    }
  };
};
