const fs = require("fs");
const path = require("path");
const express = require("express");

const { makeTask } = require("./entities");
const { taskRepository } = require("./repositories");
const { taskServices } = require("./use-cases");
const { taskControllers } = require("./controllers");
const makeTaskRoutes = require("./routes");
const makeTaskHandlers = require("./handlers/taskHandlers");
const { TaskEvents } = require("./events");
const { permissions } = require("./policies");

/**
 * A sub-module is a directory beside this file holding both an index.js and
 * its own spec (§4.2). Layer folders — entities/, models/, routes/ — have no
 * spec, so they are never mistaken for one.
 */
function findSubModules() {
  return fs
    .readdirSync(__dirname, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(__dirname, entry.name))
    .filter(
      (dir) =>
        fs.existsSync(path.join(dir, "index.js")) &&
        fs.readdirSync(dir).some((f) => f.endsWith(".spec.js"))
    );
}

/**
 * Composition root for the Task module.
 *
 * src/modules/index.js discovers this automatically and mounts `routes` under
 * `<apiPrefix>/<basePath>`. Sub-modules mount themselves beneath it, so
 * adding one needs no edit here.
 */
module.exports = function buildTaskModule(deps = {}) {
  const ownRoutes = makeTaskRoutes({
    controllers: taskControllers,
    makeControllerCallback: deps.makeControllerCallback,
    authenticate: deps.authenticate,
    middleware: deps.routeMiddleware,
  });

  const handlers = makeTaskHandlers({
    eventsHandler: deps.eventsHandler,
  });

  // Sub-modules mount before this module's own routes: Express matches in
  // registration order, so /:taskId registered first would swallow
  // /<child>/... as an identifier.
  const routes = express.Router();
  const subModules = {};
  for (const dir of findSubModules()) {
    const built = require(dir)(deps);
    subModules[path.basename(dir)] = built;
    if (built.routes) routes.use(`/${built.basePath}`, built.routes);
  }
  routes.use(ownRoutes);

  return Object.freeze({
    basePath: "tasks",
    entity: makeTask,
    repository: taskRepository,
    useCases: taskServices,
    controllers: taskControllers,
    routes,
    handlers,
    events: TaskEvents,
    permissions,
    subModules,
  });
};
