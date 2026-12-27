/**
 * PATCH a milestone.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildUpdateMilestoneController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function updateMilestone(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { milestoneId, ...changes } = validate({
        ...httpRequest.params,
        ...httpRequest.body,
      });

      const result = await milestoneServices.updateMilestone({
        milestoneId,
        actor,
        changes,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Milestone updated successfully.",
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
