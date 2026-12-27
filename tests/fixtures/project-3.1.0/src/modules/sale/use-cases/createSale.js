/**
 * Creates a sale and publishes SaleEvents.CREATED after it persists.
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateSale({
  saleRepository,
  makeSale,
  eventsHandler,
  SaleEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createSale({ actor, data, correlationId = null }) {
    try {
      const entity = makeSale({ ...data, createdBy: actor, lastModifiedBy: actor });
      const created = await saleRepository.create(entity.toObject());

      // §9.6 — publish only after persistence succeeds.
      eventsHandler.publish(
        SaleEvents.CREATED,
        makeEvent({
          eventName: SaleEvents.CREATED,
          actor,
          entity: created,
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the sale");
    }
  };
};
