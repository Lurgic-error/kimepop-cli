/**
 * Permanently deletes a invoice. Restricted (§15.5) — prefer archiveInvoice.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteInvoice({
  invoiceRepository,
  makeInvoice,
  eventsHandler,
  InvoiceEvents,
  makeEvent,
  assertCanAccessInvoice,
  enforcePolicy,
  handleServiceError,
}) {
  return async function deleteInvoice({ invoiceId, actor, reason, correlationId = null }) {
    try {
      // Read first so the audit record captures what was destroyed.
      const previous = await invoiceRepository.findById(invoiceId, { includeArchived: true });
      await enforcePolicy(assertCanAccessInvoice(actor, previous), "You may not access this invoice.");
      const result = await invoiceRepository.deleteById(invoiceId);

      eventsHandler.publish(
        InvoiceEvents.DELETED,
        makeEvent({
          eventName: InvoiceEvents.DELETED,
          actor,
          entity: null,
          previous,
          reason,
          correlationId,
        })
      );

      return result;
    } catch (error) {
      return handleServiceError(error, "Could not delete the invoice");
    }
  };
};
