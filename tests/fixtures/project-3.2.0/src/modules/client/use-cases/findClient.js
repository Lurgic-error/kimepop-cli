/**
 * Fetches one client by identifier.
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildFindClient({
  clientRepository,
  assertCanAccessClient,
  enforcePolicy,
  handleServiceError,
}) {
  return async function findClient({ clientId, includeArchived = false, actor = null }) {
    try {
      const record = await clientRepository.findById(clientId, { includeArchived });
      await enforcePolicy(assertCanAccessClient(actor, record), "You may not access this client.");
      return record;
    } catch (error) {
      return handleServiceError(error, "Could not load the client");
    }
  };
};
