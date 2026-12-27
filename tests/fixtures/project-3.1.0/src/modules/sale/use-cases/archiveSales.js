/**
 * Archives many sales.
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveSales({
  archiveSale,
  handleServiceError,
}) {
  return async function archiveSales({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const saleId of ids) {
        results.push(await archiveSale({ saleId, actor, reason, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not archive the sales");
    }
  };
};
