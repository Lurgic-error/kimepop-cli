/**
 * GET one invoice.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildFindInvoiceController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function findInvoice(httpRequest) {
    try {
      const input = validate(httpRequest.params);
      const result = await invoiceServices.findInvoice({ ...input, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Invoice retrieved successfully.",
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
