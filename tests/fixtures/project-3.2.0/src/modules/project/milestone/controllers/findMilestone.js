/**
 * GET one milestone.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildFindMilestoneController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function findMilestone(httpRequest) {
    try {
      const input = validate(httpRequest.params);
      const result = await milestoneServices.findMilestone({ ...input, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Milestone retrieved successfully.",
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
