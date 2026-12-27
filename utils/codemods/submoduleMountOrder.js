/**
 * submodule-mount-order (code phase)
 *
 * kimepop 3.0.0 mounted sub-modules on the module's own router after its
 * routes were registered, so the parent's /:id swallowed /<child>/... as an
 * identifier, and mounted them at the folder name. 3.1.0 builds an outer
 * router: sub-modules first at their basePath, then the module's own routes.
 */

const { findSnippet, replaceAll } = require("./engine");
const { namesOf, subModulesOf, fileTarget, existing } = require("./shared");

function snippets(module) {
  const { S } = namesOf(module);
  const idField = module.naming.idField;
  return {
    routesBefore: `const routes = make${S}Routes({`,
    routesAfter: `const ownRoutes = make${S}Routes({`,
    loopBefore: `const subModules = {};
  for (const dir of findSubModules()) {
    const name = path.basename(dir);
    const built = require(dir)(deps);
    subModules[name] = built;
    if (built.routes) routes.use(\`/\${name}\`, built.routes);
  }`,
    loopAfter: `// Sub-modules mount before this module's own routes: Express matches in
  // registration order, so /:${idField} registered first would swallow
  // /<child>/... as an identifier.
  const routes = express.Router();
  const subModules = {};
  for (const dir of findSubModules()) {
    const built = require(dir)(deps);
    subModules[path.basename(dir)] = built;
    if (built.routes) routes.use(\`/\${built.basePath}\`, built.routes);
  }
  routes.use(ownRoutes);`,
    pathBefore: `const path = require("path");`,
    pathAfter: `const path = require("path");
const express = require("express");`,
  };
}

module.exports = {
  id: "submodule-mount-order",
  description: "Mount sub-modules before the module's own routes, at their basePath",
  phase: "code",

  targets(ctx) {
    return existing(
      ctx.modules
        .filter((m) => subModulesOf(ctx, m).length > 0)
        .map((m) => fileTarget(m, "index.js"))
    );
  },

  isApplied(source) {
    return findSnippet(source, "routes.use(ownRoutes)") !== null;
  },

  apply(source, { module }) {
    const s = snippets(module);
    const needsExpress = !/require\(\s*["']express["']\s*\)/.test(source);
    return replaceAll(source, [
      [s.routesBefore, s.routesAfter],
      [s.loopBefore, s.loopAfter],
      needsExpress ? [s.pathBefore, s.pathAfter] : [(out) => out],
    ]);
  },

  manual({ module }) {
    const s = snippets(module);
    return (
      `In src/modules/${module.name}/index.js, mount sub-modules on an outer router before this ` +
      `module's own routes (Express matches in registration order, so /:${module.naming.idField} ` +
      `would otherwise swallow /<child>/...). Require express at the top:\n` +
      `  const express = require("express");\n` +
      `rename the router you build from make${namesOf(module).S}Routes to ownRoutes:\n` +
      `  ${s.routesAfter}\n` +
      `and replace the sub-module loop with:\n  ${s.loopAfter}\n` +
      `keeping \`routes\` in the returned object.`
    );
  },
};
