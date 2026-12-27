/**
 * PATCH — archive a sale.
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildArchiveSaleController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function archiveSale(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { saleId, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await saleServices.archiveSale({
        saleId,
        actor,
        reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Sale archived successfully.",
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
