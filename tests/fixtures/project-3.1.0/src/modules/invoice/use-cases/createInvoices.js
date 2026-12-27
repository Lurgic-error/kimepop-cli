/**
 * Creates many invoices in one write.
 *
 * Generated once from invoice.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateInvoices({
  invoiceRepository,
  makeInvoice,
  eventsHandler,
  InvoiceEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createInvoices({ actor, items, correlationId = null }) {
    try {
      const entities = items.map((data) =>
        makeInvoice({ ...data, createdBy: actor, lastModifiedBy: actor }).toObject()
      );
      const created = await invoiceRepository.createMany(entities);

      eventsHandler.publish(
        InvoiceEvents.BULK_CREATED,
        makeEvent({
          eventName: InvoiceEvents.BULK_CREATED,
          actor,
          entity: null,
          metadata: { count: created.length },
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the invoices");
    }
  };
};
