/**
 * DELETE many invoices permanently. Restricted (§15.5).
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildDeleteInvoicesController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function deleteInvoices(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await invoiceServices.deleteInvoices({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Invoices permanently deleted.",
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
