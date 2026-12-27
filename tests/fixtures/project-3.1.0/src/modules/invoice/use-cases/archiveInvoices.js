/**
 * Archives many invoices.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveInvoices({
  archiveInvoice,
  handleServiceError,
}) {
  return async function archiveInvoices({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const invoiceId of ids) {
        results.push(await archiveInvoice({ invoiceId, actor, reason, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not archive the invoices");
    }
  };
};
