const { validateArchitecture } = require("./web/project-model.mjs");
const { integrationFiles } = require("./integrations");
const { UserError } = require("../utils/project");

// Reconstruct the field set from the generation request, never from a
// browser-supplied field ID list. Use the same field parser as the CLI.
function validatePlannedLinks(services, plan) {
  if (!plan.architecture?.integrations?.length) return;
  const { parseFieldsFlag } = require("../utils/spec");
  const { routeFor } = require("./workspace-architecture");
  try {
    const modules = plan.modules.map(m => {
      function expand(fields, prefix="") {
        return Object.entries(fields).map(([name, value]) => ({
          ...value, name, options: m.options?.[prefix+name],
          ...(value.properties ? {properties: expand(value.properties,prefix+name+".")} : {}),
        }));
      }
      return {...m, fields: expand(m.fields ? parseFieldsFlag(m.fields) : {})};
    });
    validateArchitecture(plan.architecture, services, modules, routeFor);
    return new Map(modules.filter(m=>m.singular).map(m=>[(m.service||services[0].name)+"/"+m.name,m]));
  } catch {
    throw new UserError("Review integration endpoints, field mappings and permissions against the current modules.");
  }
}

// Build only files owned by the generator, rooted in manifest service slugs.
function architectureFiles(services, architecture, options) {
  try {
    validateArchitecture(architecture, services, undefined, undefined, undefined, options?.ownerIdentities);
    const files = { "project.kimepop.json": Buffer.from(JSON.stringify(architecture) + "\n") };
    if (architecture.integrations.length) {
      for (const { name } of services) {
        for (const [file, body] of Object.entries(integrationFiles(services, architecture.integrations, name, options))) {
          const key = "services/" + name + "/" + file;
          if (!/^integrations\/[a-zA-Z0-9_][\w.-]*$/.test(file) || Object.hasOwn(files, key))
            throw Error("Check generated integration file names.");
          files[key] = body;
        }
      }
    }
    return files;
  } catch {
    throw new UserError("Check the project identity, service ownership and integration contracts.");
  }
}

// A saved resource ID travels with the module. Keep the wire address
// separate so changes to an owner, controller or public mount do not
// retarget a directory link. Never mint fresh identities while reading.
function operationDirectory(resources, owner, routes) {
  const ids = new Map(resources.filter(r => r.service === owner).map(r => [r.name, r.id]));
  const seen = new Set();
  return routes.map(({id, module, method, path}) => {
    const entry = {id, module, method};
    const resource = ids.get(module);
    if (!resource) return entry;
    const mountDepth = module.split("/").length;
    const suffix = path.slice("/api/v1/".length).split("/").slice(mountDepth);
    const key = [resource, method, ...suffix.map(part => /^\{\w+\}$/.test(part) ? "{}" : part)].join("/");
    if (seen.has(key)) throw new UserError("Review duplicate operations in " + owner + "/" + module + ".");
    seen.add(key);
    return { ...entry, operationKey: key };
  });
}

module.exports = { architectureFiles, validatePlannedLinks, operationDirectory };
