/**
 * DELETE a invoice permanently. Restricted (§15.5).
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildDeleteInvoiceController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function deleteInvoice(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { invoiceId, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await invoiceServices.deleteInvoice({ invoiceId, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Invoice permanently deleted.",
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
