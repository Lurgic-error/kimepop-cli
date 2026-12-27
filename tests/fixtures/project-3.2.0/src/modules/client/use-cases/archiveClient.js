/**
 * Archives a client (§24 — preserve rather than delete).
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveClient({
  clientRepository,
  makeClient,
  eventsHandler,
  ClientEvents,
  makeEvent,
  assertCanAccessClient,
  enforcePolicy,
  handleServiceError,
}) {
  return async function archiveClient({ clientId, actor, reason, correlationId = null }) {
    try {
      const previous = await clientRepository.findById(clientId);
      await enforcePolicy(assertCanAccessClient(actor, previous), "You may not access this client.");
      const archivedEntity = makeClient(previous).archive(actor, reason);

      const archived = await clientRepository.archiveById(clientId, archivedEntity.toObject(), {
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        ClientEvents.ARCHIVED,
        makeEvent({
          eventName: ClientEvents.ARCHIVED,
          actor,
          entity: archived,
          previous,
          reason,
          correlationId,
        })
      );

      return archived;
    } catch (error) {
      return handleServiceError(error, "Could not archive the client");
    }
  };
};
