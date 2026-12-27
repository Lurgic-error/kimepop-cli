/**
 * PATCH many invoices.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildUpdateInvoicesController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function updateInvoices(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await invoiceServices.updateInvoices({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Invoices updated successfully.",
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
