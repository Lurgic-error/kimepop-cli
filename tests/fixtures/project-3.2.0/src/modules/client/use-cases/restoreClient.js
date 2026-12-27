/**
 * Returns an archived client to service.
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreClient({
  clientRepository,
  makeClient,
  eventsHandler,
  ClientEvents,
  makeEvent,
  assertCanAccessClient,
  enforcePolicy,
  handleServiceError,
}) {
  return async function restoreClient({ clientId, actor, correlationId = null }) {
    try {
      const previous = await clientRepository.findById(clientId, { includeArchived: true });
      await enforcePolicy(assertCanAccessClient(actor, previous), "You may not access this client.");
      const restoredEntity = makeClient(previous).restore(actor);

      const restored = await clientRepository.restoreById(clientId, restoredEntity.toObject());

      eventsHandler.publish(
        ClientEvents.RESTORED,
        makeEvent({
          eventName: ClientEvents.RESTORED,
          actor,
          entity: restored,
          previous,
          correlationId,
        })
      );

      return restored;
    } catch (error) {
      return handleServiceError(error, "Could not restore the client");
    }
  };
};
