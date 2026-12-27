/**
 * Applies updates to many invoices, reusing the single-record use case so every rule holds.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateInvoices({
  updateInvoice,
  handleServiceError,
}) {
  return async function updateInvoices({ actor, items, correlationId = null }) {
    try {
      const results = [];
      for (const { invoiceId, ...changes } of items) {
        results.push(await updateInvoice({ invoiceId, actor, changes, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not update the invoices");
    }
  };
};
