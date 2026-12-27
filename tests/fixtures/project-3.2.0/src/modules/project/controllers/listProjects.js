/**
 * GET a paginated list of projects.
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildListProjectsController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function listProjects(httpRequest) {
    try {
      const query = validate(httpRequest.query);
      const { data, meta } = await projectServices.listProjects({ ...query, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Projects retrieved successfully.",
          data,
          meta,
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
