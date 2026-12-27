/**
 * Creates a invoice and publishes InvoiceEvents.CREATED after it persists.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateInvoice({
  invoiceRepository,
  makeInvoice,
  eventsHandler,
  InvoiceEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createInvoice({ actor, data, correlationId = null }) {
    try {
      const entity = makeInvoice({ ...data, createdBy: actor, lastModifiedBy: actor });
      const created = await invoiceRepository.create(entity.toObject());

      // §9.6 — publish only after persistence succeeds.
      eventsHandler.publish(
        InvoiceEvents.CREATED,
        makeEvent({
          eventName: InvoiceEvents.CREATED,
          actor,
          entity: created,
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the invoice");
    }
  };
};
