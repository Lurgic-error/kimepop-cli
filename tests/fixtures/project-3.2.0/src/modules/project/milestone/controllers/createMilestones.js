/**
 * POST many milestones in one request.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildCreateMilestonesController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function createMilestones(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await milestoneServices.createMilestones({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Milestones created successfully.",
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
