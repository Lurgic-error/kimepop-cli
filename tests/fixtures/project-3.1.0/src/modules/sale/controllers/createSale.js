/**
 * POST a new sale.
 *
 * Generated once from sale.spec.js and then yours to edit.
 */
module.exports = function buildCreateSaleController({
  saleServices,
  validate,
  handleControllerError,
}) {
  return async function createSale(httpRequest) {
    try {
      const actor = httpRequest.user;
      const data = validate({
        ...httpRequest.body,
        ...(httpRequest.files ? { attachments: httpRequest.files } : {}),
      });

      const result = await saleServices.createSale({
        actor,
        data,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Sale created successfully.",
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
