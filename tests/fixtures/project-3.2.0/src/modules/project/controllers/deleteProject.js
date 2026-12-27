/**
 * DELETE a project permanently. Restricted (§15.5).
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildDeleteProjectController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function deleteProject(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { projectId, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await projectServices.deleteProject({ projectId, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Project permanently deleted.",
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
