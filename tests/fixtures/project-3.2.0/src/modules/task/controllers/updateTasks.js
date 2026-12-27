/**
 * PATCH many tasks.
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildUpdateTasksController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function updateTasks(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await taskServices.updateTasks({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Tasks updated successfully.",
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
