/**
 * Restores many sales.
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreSales({
  restoreSale,
  handleServiceError,
}) {
  return async function restoreSales({ ids, actor, correlationId = null }) {
    try {
      const results = [];
      for (const saleId of ids) {
        results.push(await restoreSale({ saleId, actor, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not restore the sales");
    }
  };
};
