/**
 * PATCH — move a invoice to another status.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildChangeInvoiceStatusController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function changeInvoiceStatus(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { invoiceId, status, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await invoiceServices.changeInvoiceStatus({
        invoiceId,
        actor,
        status,
        reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Invoice status changed successfully.",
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
