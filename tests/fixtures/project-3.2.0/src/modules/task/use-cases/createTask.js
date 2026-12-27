/**
 * Creates a task and publishes TaskEvents.CREATED after it persists.
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateTask({
  taskRepository,
  makeTask,
  eventsHandler,
  TaskEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createTask({ actor, data, correlationId = null }) {
    try {
      const entity = makeTask({ ...data, createdBy: actor, lastModifiedBy: actor });
      const created = await taskRepository.create(entity.toObject());

      // §9.6 — publish only after persistence succeeds.
      eventsHandler.publish(
        TaskEvents.CREATED,
        makeEvent({
          eventName: TaskEvents.CREATED,
          actor,
          entity: created,
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the task");
    }
  };
};
