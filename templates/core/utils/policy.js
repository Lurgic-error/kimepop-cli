const { AuthorizationError } = require("../builders/errors/types");

/**
 * Applies a module policy's verdict (§15.3).
 *
 * A policy — assertCanAccess<Entity>(actor, record) — denies access in one of
 * two ways: it throws (any error, typically AuthorizationError), or it returns
 * `false`, synchronously or from a promise. Anything else lets the call
 * through, so a policy stub that returns `true` changes nothing.
 *
 * Use cases call it as
 *
 *   await enforcePolicy(assertCanAccessInvoice(actor, previous), "You may not access this invoice.");
 *
 * rather than calling the policy bare: a bare call discards a `false` return
 * and never awaits an async policy, so a denial would silently pass.
 */
async function enforcePolicy(result, message = "You may not access this record.") {
  const verdict = await result;
  if (verdict === false) throw new AuthorizationError(message);
  return verdict;
}

module.exports = { enforcePolicy };
