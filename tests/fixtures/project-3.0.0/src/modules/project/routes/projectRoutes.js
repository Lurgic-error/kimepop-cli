const { buildMakeRoutes, authorize } = require("../../../core");
const { permissions } = require("../policies");

/** §11 — RESTful paths derived from the controller keys. */
module.exports = function makeProjectRoutes({
  controllers,
  makeControllerCallback,
  authenticate,
  middleware = {},
}) {
  return buildMakeRoutes({
    controllers,
    makeControllerCallback,
    authenticate,
    authorize,
    idField: "projectId",
    policies: { permissions },

    // §11.2 — per-action middleware (uploads, extra validation) runs after
    // authenticate/authorize and before the controller.
    middleware,
  });
};
