/**
 * POST many invoices in one request.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildCreateInvoicesController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function createInvoices(httpRequest) {
    try {
      const actor = httpRequest.user;
      const { items } = validate(httpRequest.body);

      const result = await invoiceServices.createInvoices({ actor, items,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Invoices created successfully.",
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
