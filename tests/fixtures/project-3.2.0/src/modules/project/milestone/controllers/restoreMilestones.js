/**
 * PATCH — restore many archived milestones.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildRestoreMilestonesController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function restoreMilestones(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids } = validate(httpRequest.body);

      const result = await milestoneServices.restoreMilestones({ ids, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Milestones restored successfully.",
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
