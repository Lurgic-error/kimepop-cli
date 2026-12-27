/**
 * PATCH — archive a invoice.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildArchiveInvoiceController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function archiveInvoice(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { invoiceId, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await invoiceServices.archiveInvoice({
        invoiceId,
        actor,
        reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Invoice archived successfully.",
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
