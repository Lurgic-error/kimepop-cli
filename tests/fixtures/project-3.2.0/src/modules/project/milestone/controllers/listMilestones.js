/**
 * GET a paginated list of milestones.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildListMilestonesController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function listMilestones(httpRequest) {
    try {
      const query = validate(httpRequest.query);
      const { data, meta } = await milestoneServices.listMilestones({ ...query, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Milestones retrieved successfully.",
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
