/**
 * PATCH — archive many invoices.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildArchiveInvoicesController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function archiveInvoices(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids, reason } = validate(httpRequest.body);

      const result = await invoiceServices.archiveInvoices({ ids, actor, reason,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Invoices archived successfully.",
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
