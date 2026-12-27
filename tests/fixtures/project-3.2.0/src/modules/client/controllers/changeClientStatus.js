/**
 * PATCH — move a client to another status.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildChangeClientStatusController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function changeClientStatus(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { clientId, status, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await clientServices.changeClientStatus({
        clientId,
        actor,
        status,
        reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Client status changed successfully.",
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
