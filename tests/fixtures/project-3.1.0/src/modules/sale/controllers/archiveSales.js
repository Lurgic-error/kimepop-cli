/**
 * PATCH — archive many sales.
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildArchiveSalesController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function archiveSales(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await saleServices.archiveSales({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Sales archived successfully.",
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
