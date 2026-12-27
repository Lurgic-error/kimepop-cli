/**
 * PATCH — restore many archived invoices.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildRestoreInvoicesController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function restoreInvoices(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { ids } = validate(httpRequest.body);

      const result = await invoiceServices.restoreInvoices({ ids, actor,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Invoices restored successfully.",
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
