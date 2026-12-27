/**
 * Permanently deletes a sale. Restricted (§15.5) — prefer archiveSale.
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteSale({
  saleRepository,
  makeSale,
  eventsHandler,
  SaleEvents,
  makeEvent,
  assertCanAccessSale,
  enforcePolicy,
  handleServiceError,
}) {
  return async function deleteSale({ saleId, actor, reason, correlationId = null }) {
    try {
      // Read first so the audit record captures what was destroyed.
      const previous = await saleRepository.findById(saleId, { includeArchived: true });
      await enforcePolicy(assertCanAccessSale(actor, previous), "You may not access this sale.");
      const result = await saleRepository.deleteById(saleId);

      eventsHandler.publish(
        SaleEvents.DELETED,
        makeEvent({
          eventName: SaleEvents.DELETED,
          actor,
          entity: null,
          previous,
          reason,
          correlationId,
        })
      );

      return result;
    } catch (error) {
      return handleServiceError(error, "Could not delete the sale");
    }
  };
};
