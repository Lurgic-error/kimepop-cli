/**
 * DELETE many tasks permanently. Restricted (§15.5).
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildDeleteTasksController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function deleteTasks(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await taskServices.deleteTasks({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Tasks permanently deleted.",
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
