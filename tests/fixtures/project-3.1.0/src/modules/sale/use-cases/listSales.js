/**
 * Lists sales with pagination and filters.
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildListSales({
  saleRepository,
  assertCanAccessSale,
  handleServiceError,
}) {
  return async function listSales({ filter, page, limit, sort, includeArchived, actor = null }) {
    try {
      // Row-level scoping by actor is not applied yet (roadmap phase 5); assertCanAccessSale guards single-record reads.
      return await saleRepository.findAll({ filter, page, limit, sort, includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not list sales");
    }
  };
};
