/**
 * Creates many tasks in one write.
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateTasks({
  taskRepository,
  makeTask,
  eventsHandler,
  TaskEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createTasks({ actor, items, correlationId = null }) {
    try {
      const entities = items.map((data) =>
        makeTask({ ...data, createdBy: actor, lastModifiedBy: actor }).toObject()
      );
      const created = await taskRepository.createMany(entities);

      eventsHandler.publish(
        TaskEvents.BULK_CREATED,
        makeEvent({
          eventName: TaskEvents.BULK_CREATED,
          actor,
          entity: null,
          metadata: { count: created.length },
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the tasks");
    }
  };
};
