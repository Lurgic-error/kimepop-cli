/**
 * DELETE a milestone permanently. Restricted (§15.5).
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildDeleteMilestoneController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function deleteMilestone(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { milestoneId, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await milestoneServices.deleteMilestone({ milestoneId, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Milestone permanently deleted.",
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
