/**
 * PATCH many clients.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildUpdateClientsController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function updateClients(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await clientServices.updateClients({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Clients updated successfully.",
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
