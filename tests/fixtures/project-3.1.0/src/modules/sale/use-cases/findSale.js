/**
 * Fetches one sale by identifier.
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildFindSale({
  saleRepository,
  assertCanAccessSale,
  enforcePolicy,
  handleServiceError,
}) {
  return async function findSale({ saleId, includeArchived = false, actor = null }) {
    try {
      const record = await saleRepository.findById(saleId, { includeArchived });
      await enforcePolicy(assertCanAccessSale(actor, record), "You may not access this sale.");
      return record;
    } catch (error) {
      return handleServiceError(error, "Could not load the sale");
    }
  };
};
