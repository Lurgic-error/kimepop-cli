/**
 * Where a custom action is routed — the one place that says so.
 *
 * buildMakeRoutes registers from it; the generator (validators, swagger,
 * docs/API.md, derived tests, doctor, spec validation) requires this same
 * file, as it does inflection, so a route and its documentation cannot drift.
 */

/**
 * The action's path relative to the module's mount point. `idSegment` is the
 * record id as the caller writes it: `:invoiceId` for express, `{invoiceId}`
 * for OpenAPI.
 */
function actionRoutePath(action, idSegment) {
  return action.target === "record" ? `/${idSegment}/${action.path}` : `/${action.path}`;
}

/**
 * Registration order: query and collection actions before record actions, so
 * a one-segment path such as /eligible is never taken as an identifier. The
 * order given is kept within each group.
 */
function orderActionsForRouting(actions) {
  return [
    ...actions.filter((action) => action.target !== "record"),
    ...actions.filter((action) => action.target === "record"),
  ];
}

module.exports = { actionRoutePath, orderActionsForRouting };
