/**
 * Applies updates to many sales, reusing the single-record use case so every rule holds.
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateSales({
  updateSale,
  handleServiceError,
}) {
  return async function updateSales({ actor, items, correlationId = null }) {
    try {
      const results = [];
      for (const { saleId, ...changes } of items) {
        results.push(await updateSale({ saleId, actor, changes, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not update the sales");
    }
  };
};
