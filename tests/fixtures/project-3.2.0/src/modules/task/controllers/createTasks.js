/**
 * POST many tasks in one request.
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildCreateTasksController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function createTasks(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await taskServices.createTasks({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Tasks created successfully.",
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
