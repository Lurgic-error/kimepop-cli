/**
 * Updates a client. Loads the record first so lifecycle rules and required fields are enforced (§9.3).
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateClient({
  clientRepository,
  makeClient,
  eventsHandler,
  ClientEvents,
  makeEvent,
  assertCanAccessClient,
  enforcePolicy,
  handleServiceError,
}) {
  return async function updateClient({ clientId, actor, changes, correlationId = null }) {
    try {
      // Load archived records too, so the entity can reject the update with
      // "is archived" rather than the repository reporting a bare 404.
      const previous = await clientRepository.findById(clientId, { includeArchived: true });
      await enforcePolicy(assertCanAccessClient(actor, previous), "You may not access this client.");

      // Rebuild the entity from what is stored, then apply the change set —
      // never construct an entity from partial input (§9.3).
      const updatedEntity = makeClient(previous).update(changes, actor);

      const updated = await clientRepository.updateById(clientId, updatedEntity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        ClientEvents.UPDATED,
        makeEvent({
          eventName: ClientEvents.UPDATED,
          actor,
          entity: updated,
          previous,
          changes,
          correlationId,
        })
      );

      return updated;
    } catch (error) {
      return handleServiceError(error, "Could not update the client");
    }
  };
};
