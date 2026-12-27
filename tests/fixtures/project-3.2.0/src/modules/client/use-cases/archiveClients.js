/**
 * Archives many clients.
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveClients({
  archiveClient,
  handleServiceError,
}) {
  return async function archiveClients({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const clientId of ids) {
        results.push(await archiveClient({ clientId, actor, reason, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not archive the clients");
    }
  };
};
