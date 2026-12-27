/**
 * Archives a invoice (§24 — preserve rather than delete).
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveInvoice({
  invoiceRepository,
  makeInvoice,
  eventsHandler,
  InvoiceEvents,
  makeEvent,
  assertCanAccessInvoice,
  enforcePolicy,
  handleServiceError,
}) {
  return async function archiveInvoice({ invoiceId, actor, reason, correlationId = null }) {
    try {
      const previous = await invoiceRepository.findById(invoiceId);
      await enforcePolicy(assertCanAccessInvoice(actor, previous), "You may not access this invoice.");
      const archivedEntity = makeInvoice(previous).archive(actor, reason);

      const archived = await invoiceRepository.archiveById(invoiceId, archivedEntity.toObject(), {
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        InvoiceEvents.ARCHIVED,
        makeEvent({
          eventName: InvoiceEvents.ARCHIVED,
          actor,
          entity: archived,
          previous,
          reason,
          correlationId,
        })
      );

      return archived;
    } catch (error) {
      return handleServiceError(error, "Could not archive the invoice");
    }
  };
};
