/**
 * PATCH many sales.
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildUpdateSalesController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function updateSales(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await saleServices.updateSales({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Sales updated successfully.",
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
