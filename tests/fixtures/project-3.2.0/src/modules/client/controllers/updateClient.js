/**
 * PATCH a client.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildUpdateClientController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function updateClient(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { clientId, ...changes } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await clientServices.updateClient({
        clientId,
        actor,
        changes,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Client updated successfully.",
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
