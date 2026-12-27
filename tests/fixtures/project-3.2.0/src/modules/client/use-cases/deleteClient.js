/**
 * Permanently deletes a client. Restricted (§15.5) — prefer archiveClient.
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteClient({
  clientRepository,
  makeClient,
  eventsHandler,
  ClientEvents,
  makeEvent,
  assertCanAccessClient,
  enforcePolicy,
  handleServiceError,
}) {
  return async function deleteClient({ clientId, actor, reason, correlationId = null }) {
    try {
      // Read first so the audit record captures what was destroyed.
      const previous = await clientRepository.findById(clientId, { includeArchived: true });
      await enforcePolicy(assertCanAccessClient(actor, previous), "You may not access this client.");
      const result = await clientRepository.deleteById(clientId);

      eventsHandler.publish(
        ClientEvents.DELETED,
        makeEvent({
          eventName: ClientEvents.DELETED,
          actor,
          entity: null,
          previous,
          reason,
          correlationId,
        })
      );

      return result;
    } catch (error) {
      return handleServiceError(error, "Could not delete the client");
    }
  };
};
