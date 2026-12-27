/**
 * PATCH many milestones.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildUpdateMilestonesController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function updateMilestones(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await milestoneServices.updateMilestones({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Milestones updated successfully.",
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
