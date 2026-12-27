/**
 * Updates a invoice. Loads the record first so lifecycle rules and required fields are enforced (§9.3).
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateInvoice({
  invoiceRepository,
  makeInvoice,
  eventsHandler,
  InvoiceEvents,
  makeEvent,
  assertCanAccessInvoice,
  enforcePolicy,
  handleServiceError,
}) {
  return async function updateInvoice({ invoiceId, actor, changes, correlationId = null }) {
    try {
      // Load archived records too, so the entity can reject the update with
      // "is archived" rather than the repository reporting a bare 404.
      const previous = await invoiceRepository.findById(invoiceId, { includeArchived: true });
      await enforcePolicy(assertCanAccessInvoice(actor, previous), "You may not access this invoice.");

      // Rebuild the entity from what is stored, then apply the change set —
      // never construct an entity from partial input (§9.3).
      const updatedEntity = makeInvoice(previous).update(changes, actor);

      const updated = await invoiceRepository.updateById(invoiceId, updatedEntity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        InvoiceEvents.UPDATED,
        makeEvent({
          eventName: InvoiceEvents.UPDATED,
          actor,
          entity: updated,
          previous,
          changes,
          correlationId,
        })
      );

      return updated;
    } catch (error) {
      return handleServiceError(error, "Could not update the invoice");
    }
  };
};
