/**
 * PATCH — restore many archived clients.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildRestoreClientsController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function restoreClients(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids } = validate(httpRequest.body);

      const result = await clientServices.restoreClients({ ids, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Clients restored successfully.",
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
