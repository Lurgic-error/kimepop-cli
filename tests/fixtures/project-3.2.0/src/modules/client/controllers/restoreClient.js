/**
 * PATCH — restore an archived client.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildRestoreClientController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function restoreClient(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { clientId } = validate(httpRequest.params);

      const result = await clientServices.restoreClient({ clientId, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Client restored successfully.",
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
