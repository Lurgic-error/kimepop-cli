/**
 * POST many clients in one request.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildCreateClientsController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function createClients(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await clientServices.createClients({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Clients created successfully.",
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
