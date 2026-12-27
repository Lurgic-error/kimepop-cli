/**
 * Creates a client and publishes ClientEvents.CREATED after it persists.
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateClient({
  clientRepository,
  makeClient,
  eventsHandler,
  ClientEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createClient({ actor, data, correlationId = null }) {
    try {
      const entity = makeClient({ ...data, createdBy: actor, lastModifiedBy: actor });
      const created = await clientRepository.create(entity.toObject());

      // §9.6 — publish only after persistence succeeds.
      eventsHandler.publish(
        ClientEvents.CREATED,
        makeEvent({
          eventName: ClientEvents.CREATED,
          actor,
          entity: created,
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the client");
    }
  };
};
