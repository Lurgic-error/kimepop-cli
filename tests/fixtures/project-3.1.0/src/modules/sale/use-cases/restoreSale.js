/**
 * Returns an archived sale to service.
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreSale({
  saleRepository,
  makeSale,
  eventsHandler,
  SaleEvents,
  makeEvent,
  assertCanAccessSale,
  enforcePolicy,
  handleServiceError,
}) {
  return async function restoreSale({ saleId, actor, correlationId = null }) {
    try {
      const previous = await saleRepository.findById(saleId, { includeArchived: true });
      await enforcePolicy(assertCanAccessSale(actor, previous), "You may not access this sale.");
      const restoredEntity = makeSale(previous).restore(actor);

      const restored = await saleRepository.restoreById(saleId, restoredEntity.toObject());

      eventsHandler.publish(
        SaleEvents.RESTORED,
        makeEvent({
          eventName: SaleEvents.RESTORED,
          actor,
          entity: restored,
          previous,
          correlationId,
        })
      );

      return restored;
    } catch (error) {
      return handleServiceError(error, "Could not restore the sale");
    }
  };
};
