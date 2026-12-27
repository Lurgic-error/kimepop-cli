/**
 * Updates a task. Loads the record first so lifecycle rules and required fields are enforced (§9.3).
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateTask({
  taskRepository,
  makeTask,
  eventsHandler,
  TaskEvents,
  makeEvent,
  assertCanAccessTask,
  enforcePolicy,
  handleServiceError,
}) {
  return async function updateTask({ taskId, actor, changes, correlationId = null }) {
    try {
      // Load archived records too, so the entity can reject the update with
      // "is archived" rather than the repository reporting a bare 404.
      const previous = await taskRepository.findById(taskId, { includeArchived: true });
      await enforcePolicy(assertCanAccessTask(actor, previous), "You may not access this task.");

      // Rebuild the entity from what is stored, then apply the change set —
      // never construct an entity from partial input (§9.3).
      const updatedEntity = makeTask(previous).update(changes, actor);

      const updated = await taskRepository.updateById(taskId, updatedEntity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        TaskEvents.UPDATED,
        makeEvent({
          eventName: TaskEvents.UPDATED,
          actor,
          entity: updated,
          previous,
          changes,
          correlationId,
        })
      );

      return updated;
    } catch (error) {
      return handleServiceError(error, "Could not update the task");
    }
  };
};
