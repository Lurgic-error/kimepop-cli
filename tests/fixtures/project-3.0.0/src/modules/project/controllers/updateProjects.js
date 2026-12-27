/**
 * PATCH many projects.
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildUpdateProjectsController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function updateProjects(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await projectServices.updateProjects({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Projects updated successfully.",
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
