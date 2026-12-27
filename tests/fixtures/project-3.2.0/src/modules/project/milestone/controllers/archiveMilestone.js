/**
 * PATCH — archive a milestone.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildArchiveMilestoneController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function archiveMilestone(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { milestoneId, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await milestoneServices.archiveMilestone({
        milestoneId,
        actor,
        reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Milestone archived successfully.",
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
