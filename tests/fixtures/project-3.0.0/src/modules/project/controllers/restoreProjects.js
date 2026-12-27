/**
 * PATCH — restore many archived projects.
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildRestoreProjectsController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function restoreProjects(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids } = validate(httpRequest.body);

      const result = await projectServices.restoreProjects({ ids, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Projects restored successfully.",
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
