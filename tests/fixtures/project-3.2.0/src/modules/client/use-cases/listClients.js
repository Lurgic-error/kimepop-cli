/**
 * Lists clients with pagination and filters.
 *
 * Generated once from client.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildListClients({
  clientRepository,
  assertCanAccessClient,
  handleServiceError,
}) {
  return async function listClients({ filter, page, limit, sort, includeArchived, actor = null }) {
    try {
      // Row-level scoping by actor is not applied yet (roadmap phase 5); assertCanAccessClient guards single-record reads.
      return await clientRepository.findAll({ filter, page, limit, sort, includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not list clients");
    }
  };
};
