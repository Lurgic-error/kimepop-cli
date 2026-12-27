/**
 * POST a new client.
 *
 * Generated once from client.spec.js and then yours to edit.
 */
module.exports = function buildCreateClientController({
  clientServices,
  validate,
  handleControllerError,
}) {
  return async function createClient(httpRequest) {
    try {
      const actor = httpRequest.user;
      const data = validate({
        ...httpRequest.body,
        ...(httpRequest.files ? { attachments: httpRequest.files } : {}),
      });

      const result = await clientServices.createClient({
        actor,
        data,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Client created successfully.",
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
