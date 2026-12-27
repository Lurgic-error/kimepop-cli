const generated = require("../_generated/validators");

/**
 * Request validators. The derived rules come from the spec; add or wrap
 * validators here when a request needs shaping the spec cannot express.
 *
 *   const { validateCreateClient } = generated;
 *   module.exports = {
 *     ...generated,
 *     validateCreateClient: (input) => {
 *       const data = validateCreateClient(input);
 *       // extra request-shape rules here
 *       return data;
 *     },
 *   };
 *
 * An internal field (§13) is never settable and is excluded from SORTABLE by
 * default, because sorting by a secret is an ordering oracle. If a field
 * genuinely needs to be sortable after the server takes ownership of it, pass
 * it as extraSortable to validateListClients — deliberately, per call:
 *
 *   const { validateListClients } = generated;
 *   module.exports = {
 *     ...generated,
 *     validateListClients: (query) =>
 *       validateListClients(query, { extraSortable: ["lockedAt"] }),
 *   };
 */
module.exports = { ...generated };
