/**
 * PATCH — restore an archived invoice.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildRestoreInvoiceController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function restoreInvoice(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { invoiceId } = validate(httpRequest.params);

      const result = await invoiceServices.restoreInvoice({ invoiceId, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Invoice restored successfully.",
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
