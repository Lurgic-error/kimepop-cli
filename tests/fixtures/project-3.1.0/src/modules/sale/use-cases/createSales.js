/**
 * Creates many sales in one write.
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateSales({
  saleRepository,
  makeSale,
  eventsHandler,
  SaleEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createSales({ actor, items, correlationId = null }) {
    try {
      const entities = items.map((data) =>
        makeSale({ ...data, createdBy: actor, lastModifiedBy: actor }).toObject()
      );
      const created = await saleRepository.createMany(entities);

      eventsHandler.publish(
        SaleEvents.BULK_CREATED,
        makeEvent({
          eventName: SaleEvents.BULK_CREATED,
          actor,
          entity: null,
          metadata: { count: created.length },
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the sales");
    }
  };
};
