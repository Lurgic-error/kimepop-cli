/**
 * PATCH a sale.
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildUpdateSaleController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function updateSale(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { saleId, ...changes } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await saleServices.updateSale({
        saleId,
        actor,
        changes,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Sale updated successfully.",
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
