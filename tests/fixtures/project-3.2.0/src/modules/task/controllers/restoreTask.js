/**
 * PATCH — restore an archived task.
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildRestoreTaskController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function restoreTask(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { taskId } = validate(httpRequest.params);

      const result = await taskServices.restoreTask({ taskId, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Task restored successfully.",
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
