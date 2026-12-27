const generated = require("../_generated/validators");

/**
 * Request validators. The derived rules come from the spec; add or wrap
 * validators here when a request needs shaping the spec cannot express.
 *
 *   const { validateCreateProject } = generated;
 *   module.exports = {
 *     ...generated,
 *     validateCreateProject: (input) => {
 *       const data = validateCreateProject(input);
 *       // extra request-shape rules here
 *       return data;
 *     },
 *   };
 *
 * An internal field (§13) is never settable and is excluded from SORTABLE by
 * default, because sorting by a secret is an ordering oracle. If a field
 * genuinely needs to be sortable after the server takes ownership of it, pass
 * it as extraSortable to validateListProjects — deliberately, per call:
 *
 *   const { validateListProjects } = generated;
 *   module.exports = {
 *     ...generated,
 *     validateListProjects: (query) =>
 *       validateListProjects(query, { extraSortable: ["lockedAt"] }),
 *   };
 */
module.exports = { ...generated };
