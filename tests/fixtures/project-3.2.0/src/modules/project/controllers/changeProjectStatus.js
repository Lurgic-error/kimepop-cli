/**
 * PATCH — move a project to another status.
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildChangeProjectStatusController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function changeProjectStatus(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { projectId, status, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await projectServices.changeProjectStatus({
        projectId,
        actor,
        status,
        reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Project status changed successfully.",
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
