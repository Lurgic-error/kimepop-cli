/**
 * PATCH — restore an archived sale.
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildRestoreSaleController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function restoreSale(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { saleId } = validate(httpRequest.params);

      const result = await saleServices.restoreSale({ saleId, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Sale restored successfully.",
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
