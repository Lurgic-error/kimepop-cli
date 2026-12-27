/**
 * Permanently deletes many sales. Restricted (§15.5).
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteSales({
  deleteSale,
  handleServiceError,
}) {
  return async function deleteSales({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const saleId of ids) {
        results.push(await deleteSale({ saleId, actor, reason, correlationId }));
      }
      return { deleted: true, deletedCount: results.length };
    } catch (error) {
      return handleServiceError(error, "Could not delete the sales");
    }
  };
};
