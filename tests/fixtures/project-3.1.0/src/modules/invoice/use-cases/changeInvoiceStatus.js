/**
 * Moves a invoice to another status through the entity's transition table (§6.4).
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildChangeInvoiceStatus({
  invoiceRepository,
  makeInvoice,
  eventsHandler,
  InvoiceEvents,
  makeEvent,
  assertCanAccessInvoice,
  enforcePolicy,
  handleServiceError,
}) {
  return async function changeInvoiceStatus({ invoiceId, actor, status, reason = null, correlationId = null }) {
    try {
      const previous = await invoiceRepository.findById(invoiceId);
      await enforcePolicy(assertCanAccessInvoice(actor, previous), "You may not access this invoice.");

      // The entity refuses a transition its table does not allow.
      const entity = makeInvoice(previous).changeStatus(status, actor, reason);

      const updated = await invoiceRepository.updateById(invoiceId, entity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        InvoiceEvents.STATUS_CHANGED,
        makeEvent({
          eventName: InvoiceEvents.STATUS_CHANGED,
          actor,
          entity: updated,
          previous,
          reason,
          metadata: { previousStatus: previous.status, status },
          correlationId,
        })
      );

      return updated;
    } catch (error) {
      return handleServiceError(error, "Could not change the invoice status");
    }
  };
};
