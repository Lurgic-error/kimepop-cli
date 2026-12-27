/**
 * PATCH — restore many archived sales.
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildRestoreSalesController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function restoreSales(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids } = validate(httpRequest.body);

      const result = await saleServices.restoreSales({ ids, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Sales restored successfully.",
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
