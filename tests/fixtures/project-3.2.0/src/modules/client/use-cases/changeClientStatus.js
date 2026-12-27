/**
 * Moves a client to another status through the entity's transition table (§6.4).
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildChangeClientStatus({
  clientRepository,
  makeClient,
  eventsHandler,
  ClientEvents,
  makeEvent,
  assertCanAccessClient,
  enforcePolicy,
  handleServiceError,
}) {
  return async function changeClientStatus({ clientId, actor, status, reason = null, correlationId = null }) {
    try {
      const previous = await clientRepository.findById(clientId);
      await enforcePolicy(assertCanAccessClient(actor, previous), "You may not access this client.");

      // The entity refuses a transition its table does not allow.
      const entity = makeClient(previous).changeStatus(status, actor, reason);

      const updated = await clientRepository.updateById(clientId, entity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        ClientEvents.STATUS_CHANGED,
        makeEvent({
          eventName: ClientEvents.STATUS_CHANGED,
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
      return handleServiceError(error, "Could not change the client status");
    }
  };
};
