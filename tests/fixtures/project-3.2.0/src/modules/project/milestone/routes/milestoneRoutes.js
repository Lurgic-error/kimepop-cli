const { buildMakeRoutes, authorize } = require("../../../../core");
const { permissions } = require("../policies");
const { actionControllers, actionRoutes } = require("../_generated/actions");

/** §11 — RESTful paths derived from the controller keys. */
module.exports = function makeMilestoneRoutes({
  controllers,
  makeControllerCallback,
  authenticate,
  middleware = {},
}) {
  return buildMakeRoutes({
    controllers: { ...controllers, ...actionControllers },
    makeControllerCallback,
    authenticate,
    authorize,
    idField: "milestoneId",
    entityName: "Milestone",
    entityPlural: "Milestones",
    policies: { permissions },

    // Custom actions declared in the spec (customActions), composed in
    // _generated/actions.js; they register before the CRUD routes.
    actions: actionRoutes,

    // §11.2 — per-action middleware (uploads, extra validation) runs after
    // authenticate/authorize and before the controller.
    middleware,
  });
};
