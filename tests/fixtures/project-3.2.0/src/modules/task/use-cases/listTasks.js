/**
 * Lists tasks with pagination and filters.
 *
 * Generated once from task.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildListTasks({
  taskRepository,
  assertCanAccessTask,
  handleServiceError,
}) {
  return async function listTasks({ filter, page, limit, sort, includeArchived, actor = null }) {
    try {
      // Row-level scoping by actor is not applied yet (roadmap phase 5); assertCanAccessTask guards single-record reads.
      return await taskRepository.findAll({ filter, page, limit, sort, includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not list tasks");
    }
  };
};
