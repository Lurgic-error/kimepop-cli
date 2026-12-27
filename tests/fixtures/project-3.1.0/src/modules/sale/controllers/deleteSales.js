/**
 * DELETE many sales permanently. Restricted (§15.5).
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildDeleteSalesController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function deleteSales(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await saleServices.deleteSales({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Sales permanently deleted.",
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
