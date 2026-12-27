/**
 * The error every spec refusal throws. It lives in its own file so that
 * utils/spec.js and utils/customActions.js can both require it without a
 * require cycle; utils/spec.js re-exports it for existing callers.
 */
class SpecError extends Error {}

module.exports = { SpecError };
