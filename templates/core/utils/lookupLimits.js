/**
 * The caps `GET /lookup` answers under — the one place that says so.
 *
 * `buildMakeLookup` enforces them, `buildMakeRepository#searchPrefix` caps
 * its own query to the same number, and the generator (OpenAPI parameters,
 * KIMEPOP.md) requires this file, as it does inflection and actionRoutes, so
 * a limit and its documentation cannot drift.
 */
const MAX_IDS = 200;
const MAX_Q = 100;
const SEARCH_LIMIT = 20;
const SEARCH_TIMEOUT_MS = 5000;

module.exports = { MAX_IDS, MAX_Q, SEARCH_LIMIT, SEARCH_TIMEOUT_MS };
