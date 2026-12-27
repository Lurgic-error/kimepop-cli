/**
 * POST a new invoice.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 */
module.exports = function buildCreateInvoiceController({
  invoiceServices,
  validate,
  handleControllerError,
}) {
  return async function createInvoice(httpRequest) {
    try {
      const actor = httpRequest.user;
      const data = validate({
        ...httpRequest.body,
        ...(httpRequest.files ? { attachments: httpRequest.files } : {}),
      });

      const result = await invoiceServices.createInvoice({
        actor,
        data,
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: "Invoice created successfully.",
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
