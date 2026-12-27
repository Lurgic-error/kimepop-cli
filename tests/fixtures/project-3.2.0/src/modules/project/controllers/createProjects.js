/**
 * POST many projects in one request.
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildCreateProjectsController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function createProjects(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await projectServices.createProjects({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Projects created successfully.",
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
