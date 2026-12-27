/**
 * PATCH — archive a task.
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildArchiveTaskController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function archiveTask(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { taskId, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await taskServices.archiveTask({
        taskId,
        actor,
        reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Task archived successfully.",
          data: result,
        },
      };
    } catch (error) {
      return handleControllerError(error, {
        log: httpRequest.log,
        correlationId: httpRequest.correlationId,
      });
    }
  };
};
