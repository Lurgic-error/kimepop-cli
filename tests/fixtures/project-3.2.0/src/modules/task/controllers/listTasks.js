/**
 * GET a paginated list of tasks.
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildListTasksController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function listTasks(httpRequest) {
    try {
      const query = validate(httpRequest.query);
      const { data, meta } = await taskServices.listTasks({ ...query, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Tasks retrieved successfully.",
          data,
          meta,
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
