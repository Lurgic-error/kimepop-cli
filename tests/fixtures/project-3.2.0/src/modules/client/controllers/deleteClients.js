/**
 * DELETE many clients permanently. Restricted (§15.5).
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildDeleteClientsController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function deleteClients(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await clientServices.deleteClients({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Clients permanently deleted.",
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
