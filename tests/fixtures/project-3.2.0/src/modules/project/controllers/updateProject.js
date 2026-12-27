/**
 * PATCH a project.
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildUpdateProjectController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function updateProject(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { projectId, ...changes } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await projectServices.updateProject({
        projectId,
        actor,
        changes,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Project updated successfully.",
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
