/**
 * PATCH — archive many projects.
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildArchiveProjectsController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function archiveProjects(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await projectServices.archiveProjects({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Projects archived successfully.",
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
