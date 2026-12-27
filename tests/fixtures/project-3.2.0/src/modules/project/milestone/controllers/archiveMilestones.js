/**
 * PATCH — archive many milestones.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 */
module.exports = function buildArchiveMilestonesController({
  milestoneServices,
  validate,
  handleControllerError,
}) {
  return async function archiveMilestones(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await milestoneServices.archiveMilestones({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Milestones archived successfully.",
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
