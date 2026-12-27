/**
 * Restores many clients.
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreClients({
  restoreClient,
  handleServiceError,
}) {
  return async function restoreClients({ ids, actor, correlationId = null }) {
    try {
      const results = [];
      for (const clientId of ids) {
        results.push(await restoreClient({ clientId, actor, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not restore the clients");
    }
  };
};
