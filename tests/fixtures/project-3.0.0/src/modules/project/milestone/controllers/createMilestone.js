/**
 * POST a new milestone.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildCreateMilestoneController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function createMilestone(httpRequest) {
    try {
      const actor = httpRequest.user;
      const data = validate({
        ...httpRequest.body,
        ...(httpRequest.files ? { attachments: httpRequest.files } : {}),
      });

      const result = await milestoneServices.createMilestone({
        actor,
        data,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Milestone created successfully.",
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
