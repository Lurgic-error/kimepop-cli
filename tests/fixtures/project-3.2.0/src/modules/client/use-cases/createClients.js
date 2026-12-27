/**
 * Creates many clients in one write.
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateClients({
  clientRepository,
  makeClient,
  eventsHandler,
  ClientEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createClients({ actor, items, correlationId = null }) {
    try {
      const entities = items.map((data) =>
        makeClient({ ...data, createdBy: actor, lastModifiedBy: actor }).toObject()
      );
      const created = await clientRepository.createMany(entities);

      eventsHandler.publish(
        ClientEvents.BULK_CREATED,
        makeEvent({
          eventName: ClientEvents.BULK_CREATED,
          actor,
          entity: null,
          metadata: { count: created.length },
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the clients");
    }
  };
};
