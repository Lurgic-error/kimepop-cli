/**
 * PATCH — archive many tasks.
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildArchiveTasksController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function archiveTasks(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await taskServices.archiveTasks({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Tasks archived successfully.",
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
