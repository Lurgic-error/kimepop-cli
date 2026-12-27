/**
 * Archives a sale (§24 — preserve rather than delete).
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveSale({
  saleRepository,
  makeSale,
  eventsHandler,
  SaleEvents,
  makeEvent,
  assertCanAccessSale,
  enforcePolicy,
  handleServiceError,
}) {
  return async function archiveSale({ saleId, actor, reason, correlationId = null }) {
    try {
      const previous = await saleRepository.findById(saleId);
      await enforcePolicy(assertCanAccessSale(actor, previous), "You may not access this sale.");
      const archivedEntity = makeSale(previous).archive(actor, reason);

      const archived = await saleRepository.archiveById(saleId, archivedEntity.toObject(), {
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        SaleEvents.ARCHIVED,
        makeEvent({
          eventName: SaleEvents.ARCHIVED,
          actor,
          entity: archived,
          previous,
          reason,
          correlationId,
        })
      );

      return archived;
    } catch (error) {
      return handleServiceError(error, "Could not archive the sale");
    }
  };
};
