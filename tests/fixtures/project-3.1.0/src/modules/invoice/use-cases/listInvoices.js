/**
 * Lists invoices with pagination and filters.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildListInvoices({
  invoiceRepository,
  assertCanAccessInvoice,
  handleServiceError,
}) {
  return async function listInvoices({ filter, page, limit, sort, includeArchived, actor = null }) {
    try {
      // Row-level scoping by actor is not applied yet (roadmap phase 5); assertCanAccessInvoice guards single-record reads.
      return await invoiceRepository.findAll({ filter, page, limit, sort, includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not list invoices");
    }
  };
};
