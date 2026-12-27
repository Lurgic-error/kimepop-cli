/**
 * DELETE many projects permanently. Restricted (§15.5).
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildDeleteProjectsController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function deleteProjects(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await projectServices.deleteProjects({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Projects permanently deleted.",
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
