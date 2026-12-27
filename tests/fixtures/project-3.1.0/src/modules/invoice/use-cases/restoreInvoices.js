/**
 * Restores many invoices.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreInvoices({
  restoreInvoice,
  handleServiceError,
}) {
  return async function restoreInvoices({ ids, actor, correlationId = null }) {
    try {
      const results = [];
      for (const invoiceId of ids) {
        results.push(await restoreInvoice({ invoiceId, actor, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not restore the invoices");
    }
  };
};
