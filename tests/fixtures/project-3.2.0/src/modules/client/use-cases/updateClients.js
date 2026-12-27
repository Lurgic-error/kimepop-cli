/**
 * Applies updates to many clients, reusing the single-record use case so every rule holds.
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateClients({
  updateClient,
  handleServiceError,
}) {
  return async function updateClients({ actor, items, correlationId = null }) {
    try {
      const results = [];
      for (const { clientId, ...changes } of items) {
        results.push(await updateClient({ clientId, actor, changes, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not update the clients");
    }
  };
};
