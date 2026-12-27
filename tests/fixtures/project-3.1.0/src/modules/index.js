const fs = require("fs");
const path = require("path");
const { logger } = require("../core/logging/logger");

/**
 * Module registry.
 *
 * Every directory here that exports a build function from index.js is
 * discovered and mounted automatically — adding a module never requires
 * editing this file, and a module is reachable the moment it exists.
 */
function loadModules(deps = {}) {
  const modules = {};

  for (const entry of fs.readdirSync(__dirname, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;

    const modulePath = path.join(__dirname, entry.name);
    if (!fs.existsSync(path.join(modulePath, "index.js"))) continue;

    const build = require(modulePath);
    if (typeof build !== "function") {
      logger.warn(
        { module: entry.name },
        "Skipping module: index.js does not export a build function"
      );
      continue;
    }

    modules[entry.name] = build(deps);
  }

  return modules;
}

/** Mounts every loaded module's router under `<apiPrefix>/<basePath>`. */
function mountModules(app, modules, { apiPrefix = "/api/v1" } = {}) {
  const mounted = [];

  for (const [name, module] of Object.entries(modules)) {
    if (!module?.routes) {
      logger.warn({ module: name }, "Module exposes no routes; not mounted");
      continue;
    }
    const basePath = module.basePath || name;
    const mountPath = `${apiPrefix}/${basePath}`;
    app.use(mountPath, module.routes);
    mounted.push(mountPath);
  }

  logger.info({ mounted }, `Mounted ${mounted.length} module route group(s)`);
  return mounted;
}

module.exports = { loadModules, mountModules };
