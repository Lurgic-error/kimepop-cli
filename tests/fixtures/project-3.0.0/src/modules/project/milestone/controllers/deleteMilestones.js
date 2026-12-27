/**
 * DELETE many milestones permanently. Restricted (§15.5).
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildDeleteMilestonesController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function deleteMilestones(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await milestoneServices.deleteMilestones({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Milestones permanently deleted.",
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
