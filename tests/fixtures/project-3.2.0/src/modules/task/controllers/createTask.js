/**
 * POST a new task.
 *
 * Generated once from task.spec.js and then yours to edit.
 */
module.exports = function buildCreateTaskController({
  taskServices,
  validate,
  handleControllerError,
}) {
  return async function createTask(httpRequest) {
    try {
      const actor = httpRequest.user;
      const data = validate({
        ...httpRequest.body,
        ...(httpRequest.files ? { attachments: httpRequest.files } : {}),
      });

      const result = await taskServices.createTask({
        actor,
        data,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Task created successfully.",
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
