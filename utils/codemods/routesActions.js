/**
 * routes-actions (code phase)
 *
 * kimepop 3.2.0 composes a module's custom actions (the spec's customActions)
 * into a derived registry, `_generated/actions.js`, which every module gets
 * from `generate` — with or without custom actions. The module template's
 * routes file hands that registry to buildMakeRoutes: the action controllers
 * beside the CRUD ones, and the action routes, which register before them.
 * A 3.1.0 routes file (or a 3.0.0 one, once routes-entity-name has run) does
 * neither, so a declared action would be silently unrouted. This makes both
 * edits exactly as the template writes them, or neither.
 */

const { replaceAll } = require("./engine");
const { fileTarget, existing, stripComments } = require("./shared");

const REQUIRE_POLICIES = 'const { permissions } = require("../policies");';
const REQUIRE_ACTIONS = 'const { actionControllers, actionRoutes } = require("../_generated/actions");';
const CONTROLLERS = "controllers: { ...controllers, ...actionControllers },";
const ACTIONS = "actions: actionRoutes,";

module.exports = {
  id: "routes-actions",
  description: "Pass the derived custom-action registry to buildMakeRoutes in each module's routes file",
  phase: "code",

  targets(ctx) {
    return existing(ctx.modules.map((m) => fileTarget(m, "routes", `${m.naming.camelSingular}Routes.js`)));
  },

  isApplied(source) {
    const code = stripComments(source);
    return /\bactionRoutes\b/.test(code) && /\bactionControllers\b/.test(code);
  },

  apply(source) {
    return replaceAll(source, [
      [REQUIRE_POLICIES, `${REQUIRE_POLICIES}\n${REQUIRE_ACTIONS}`],
      [
        `buildMakeRoutes({
    controllers,
    makeControllerCallback,`,
        `buildMakeRoutes({
    ${CONTROLLERS}
    makeControllerCallback,`,
      ],
      [
        `policies: { permissions },

    // §11.2 — per-action middleware`,
        `policies: { permissions },

    // Custom actions declared in the spec (customActions), composed in
    // _generated/actions.js; they register before the CRUD routes.
    ${ACTIONS}

    // §11.2 — per-action middleware`,
      ],
    ]);
  },

  manual({ module }) {
    return (
      `In src/modules/${module.name}/routes/${module.naming.camelSingular}Routes.js, wire the module's ` +
      `custom actions (derived into _generated/actions.js by generate) into buildMakeRoutes.\n` +
      `Add, after the policies require:\n    ${REQUIRE_ACTIONS}\n` +
      `and in the buildMakeRoutes({ ... }) call, pass the action controllers with the CRUD ones and the action routes:\n` +
      `    ${CONTROLLERS}\n    ${ACTIONS}\n` +
      `Without these, a customAction declared in the spec is not routed.`
    );
  },
};
