// Module annotations use the scaffold's default mount. Resolve it once
// for the deployment, without trusting request Host or forwarding headers.
function configureOpenAPI(spec, prefix = process.env.API_PREFIX || "/api/v1") {
  if (prefix === "/api/v1") return spec;
  if (!/^([/][A-Za-z0-9_-]+)+$/.test(prefix) || /^\/docs(\/|$)/i.test(prefix))
    throw new Error("API_PREFIX must be a local path outside /docs.");
  const paths = {};
  for (const [route, methods] of Object.entries(spec.paths)) {
    const target = route.replace(/^\/api\/v1(?=\/|$)/, prefix);
    if (Object.hasOwn(paths, target)) throw new Error("Duplicate OpenAPI path after applying API_PREFIX.");
    paths[target] = methods;
  }
  return { ...spec, paths };
}

module.exports = { configureOpenAPI };
