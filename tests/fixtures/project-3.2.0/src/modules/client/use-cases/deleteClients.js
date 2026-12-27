/**
 * Permanently deletes many clients. Restricted (§15.5).
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteClients({
  deleteClient,
  handleServiceError,
}) {
  return async function deleteClients({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const clientId of ids) {
        results.push(await deleteClient({ clientId, actor, reason, correlationId }));
      }
      return { deleted: true, deletedCount: results.length };
    } catch (error) {
      return handleServiceError(error, "Could not delete the clients");
    }
  };
};
