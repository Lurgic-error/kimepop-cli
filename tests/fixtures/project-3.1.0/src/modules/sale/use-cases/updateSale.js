/**
 * Updates a sale. Loads the record first so lifecycle rules and required fields are enforced (§9.3).
 *
 * Generated once from sale.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateSale({
  saleRepository,
  makeSale,
  eventsHandler,
  SaleEvents,
  makeEvent,
  assertCanAccessSale,
  enforcePolicy,
  handleServiceError,
}) {
  return async function updateSale({ saleId, actor, changes, correlationId = null }) {
    try {
      // Load archived records too, so the entity can reject the update with
      // "is archived" rather than the repository reporting a bare 404.
      const previous = await saleRepository.findById(saleId, { includeArchived: true });
      await enforcePolicy(assertCanAccessSale(actor, previous), "You may not access this sale.");

      // Rebuild the entity from what is stored, then apply the change set —
      // never construct an entity from partial input (§9.3).
      const updatedEntity = makeSale(previous).update(changes, actor);

      const updated = await saleRepository.updateById(saleId, updatedEntity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        SaleEvents.UPDATED,
        makeEvent({
          eventName: SaleEvents.UPDATED,
          actor,
          entity: updated,
          previous,
          changes,
          correlationId,
        })
      );

      return updated;
    } catch (error) {
      return handleServiceError(error, "Could not update the sale");
    }
  };
};
