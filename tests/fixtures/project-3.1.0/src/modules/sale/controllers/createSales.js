/**
 * POST many sales in one request.
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildCreateSalesController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function createSales(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await saleServices.createSales({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Sales created successfully.",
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
