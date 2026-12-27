/**
 * GET one client.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildFindClientController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function findClient(httpRequest) {
    try {
      const input = validate(httpRequest.params);
      const result = await clientServices.findClient({ ...input, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Client retrieved successfully.",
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
