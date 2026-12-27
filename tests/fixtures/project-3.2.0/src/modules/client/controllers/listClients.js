/**
 * GET a paginated list of clients.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildListClientsController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function listClients(httpRequest) {
    try {
      const query = validate(httpRequest.query);
      const { data, meta } = await clientServices.listClients({ ...query, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Clients retrieved successfully.",
          data,
          meta,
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
