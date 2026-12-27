/**
 * PATCH — archive a project.
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildArchiveProjectController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function archiveProject(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { projectId, reason } = validate({
        ...httpRequest.params,
        ...httpRequest.body,
      });

      const result = await projectServices.archiveProject({
        projectId,
        actor,
        reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Project archived successfully.",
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
