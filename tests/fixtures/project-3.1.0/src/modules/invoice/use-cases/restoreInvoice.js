/**
 * Returns an archived invoice to service.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreInvoice({
  invoiceRepository,
  makeInvoice,
  eventsHandler,
  InvoiceEvents,
  makeEvent,
  assertCanAccessInvoice,
  enforcePolicy,
  handleServiceError,
}) {
  return async function restoreInvoice({ invoiceId, actor, correlationId = null }) {
    try {
      const previous = await invoiceRepository.findById(invoiceId, { includeArchived: true });
      await enforcePolicy(assertCanAccessInvoice(actor, previous), "You may not access this invoice.");
      const restoredEntity = makeInvoice(previous).restore(actor);

      const restored = await invoiceRepository.restoreById(invoiceId, restoredEntity.toObject());

      eventsHandler.publish(
        InvoiceEvents.RESTORED,
        makeEvent({
          eventName: InvoiceEvents.RESTORED,
          actor,
          entity: restored,
          previous,
          correlationId,
        })
      );

      return restored;
    } catch (error) {
      return handleServiceError(error, "Could not restore the invoice");
    }
  };
};
