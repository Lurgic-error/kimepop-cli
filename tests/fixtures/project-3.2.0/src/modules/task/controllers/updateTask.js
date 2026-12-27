/**
 * PATCH a task.
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildUpdateTaskController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function updateTask(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { taskId, ...changes } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await taskServices.updateTask({
        taskId,
        actor,
        changes,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Task updated successfully.",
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
