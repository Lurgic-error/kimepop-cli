/**
 * PATCH — archive many clients.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildArchiveClientsController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function archiveClients(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await clientServices.archiveClients({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Clients archived successfully.",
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
