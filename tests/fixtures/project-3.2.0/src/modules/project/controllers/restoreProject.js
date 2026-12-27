/**
 * PATCH — restore an archived project.
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildRestoreProjectController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function restoreProject(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { projectId } = validate(httpRequest.params);

      const result = await projectServices.restoreProject({ projectId, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Project restored successfully.",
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
