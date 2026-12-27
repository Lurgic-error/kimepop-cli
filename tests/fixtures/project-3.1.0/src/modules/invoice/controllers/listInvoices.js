/**
 * GET a paginated list of invoices.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildListInvoicesController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function listInvoices(httpRequest) {
    try {
      const query = validate(httpRequest.query);
      const { data, meta } = await invoiceServices.listInvoices({ ...query, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Invoices retrieved successfully.",
          data,
          meta,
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
