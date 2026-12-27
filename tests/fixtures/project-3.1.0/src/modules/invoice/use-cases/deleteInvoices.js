/**
 * Permanently deletes many invoices. Restricted (§15.5).
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteInvoices({
  deleteInvoice,
  handleServiceError,
}) {
  return async function deleteInvoices({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const invoiceId of ids) {
        results.push(await deleteInvoice({ invoiceId, actor, reason, correlationId }));
      }
      return { deleted: true, deletedCount: results.length };
    } catch (error) {
      return handleServiceError(error, "Could not delete the invoices");
    }
  };
};
