/**
 * PATCH — restore an archived milestone.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildRestoreMilestoneController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function restoreMilestone(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { milestoneId } = validate(httpRequest.params);

      const result = await milestoneServices.restoreMilestone({ milestoneId, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Milestone restored successfully.",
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
