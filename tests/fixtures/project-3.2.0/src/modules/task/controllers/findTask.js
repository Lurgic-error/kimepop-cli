/**
 * GET one task.
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildFindTaskController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function findTask(httpRequest) {
    try {
      const input = validate(httpRequest.params);
      const result = await taskServices.findTask({ ...input, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Task retrieved successfully.",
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
