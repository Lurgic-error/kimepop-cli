/**
 * PATCH — restore many archived tasks.
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildRestoreTasksController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function restoreTasks(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids } = validate(httpRequest.body);

      const result = await taskServices.restoreTasks({ ids, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Tasks restored successfully.",
          data: result,
          meta: { count: result.length },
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
