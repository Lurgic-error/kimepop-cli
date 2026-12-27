/**
 * PATCH — archive a client.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildArchiveClientController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function archiveClient(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { clientId, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await clientServices.archiveClient({
        clientId,
        actor,
        reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Client archived successfully.",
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
