/**
 * GET one sale.
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildFindSaleController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function findSale(httpRequest) {
    try {
      const input = validate(httpRequest.params);
      const result = await saleServices.findSale({ ...input, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Sale retrieved successfully.",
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
