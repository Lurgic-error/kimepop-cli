/**
 * DELETE a client permanently. Restricted (§15.5).
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildDeleteClientController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function deleteClient(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { clientId, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await clientServices.deleteClient({ clientId, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Client permanently deleted.",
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
