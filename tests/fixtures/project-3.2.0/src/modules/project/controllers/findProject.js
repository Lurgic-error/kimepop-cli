/**
 * GET one project.
 *
 * Generated once from project.spec.js and then yours to edit.
 */
module.exports = function buildFindProjectController({
  projectServices,
  validate,
  handleControllerError,
}) {
  return async function findProject(httpRequest) {
    try {
      const input = validate(httpRequest.params);
      const result = await projectServices.findProject({ ...input, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Project retrieved successfully.",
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
