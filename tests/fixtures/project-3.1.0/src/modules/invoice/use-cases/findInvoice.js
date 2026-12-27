/**
 * Fetches one invoice by identifier.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildFindInvoice({
  invoiceRepository,
  assertCanAccessInvoice,
  enforcePolicy,
  handleServiceError,
}) {
  return async function findInvoice({ invoiceId, includeArchived = false, actor = null }) {
    try {
      const record = await invoiceRepository.findById(invoiceId, { includeArchived });
      await enforcePolicy(assertCanAccessInvoice(actor, record), "You may not access this invoice.");
      return record;
    } catch (error) {
      return handleServiceError(error, "Could not load the invoice");
    }
  };
};
