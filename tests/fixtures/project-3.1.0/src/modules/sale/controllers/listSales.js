/**
 * GET a paginated list of sales.
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildListSalesController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function listSales(httpRequest) {
    try {
      const query = validate(httpRequest.query);
      const { data, meta } = await saleServices.listSales({ ...query, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Sales retrieved successfully.",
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
