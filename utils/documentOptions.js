// Shared by CLI normalization, GUI source review and API documentation.
// Never execute code from the service while deciding whether it can upgrade.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");

const keys = ["files", "unarchive", "exportFields", "lockPublished"];
const enabled = (spec) => !!spec && keys.some((key) => spec[key] !== undefined);
const settings = (spec) =>
  Object.fromEntries(keys.filter((key) => spec[key] !== undefined).map((key) => [key, spec[key]]));

// Publication is emitted as two ordinary generated commands. Restore owns
// both its standard route and its optional alias.
function routes(spec) {
  if (!enabled(spec)) return [];
  const { documentOperations } = require("../gui/web/domain.mjs");
  return documentOperations({ behavior: settings(spec) }).map((route) => ({
    ...route,
    permission:
      route.name === "unarchive" ? spec.permissions.restore : spec.naming.camelSingular + ":" + route.name,
    ...(route.name !== "unarchive" ? { read: spec.permissions.read } : {}),
  }));
}

function normalize(
  raw,
  { name, naming, fields, statuses, transitions, actions, permissions, customActions },
) {
  if (Object.hasOwn(raw, "publication"))
    throw Error(
      "Use --publication when creating the module. Installed publication requires both managed actions.",
    );
  if (!enabled(raw)) return {};
  const { nodePublicationActions, validateDocumentOperations } = require("../gui/web/domain.mjs");
  const presets = nodePublicationActions();
  const publication = raw.lockPublished;
  if (
    publication !== undefined &&
    (publication !== true ||
      !Object.entries(presets).every(([key, preset]) => isDeepStrictEqual(raw.customActions?.[key], preset)))
  )
    throw Error("Keep the generated publish and unpublish commands, grants and publication lock together.");
  const remaining = customActions.filter((action) => !(publication && Object.hasOwn(presets, action.name)));
  const behavior = {
    ...raw,
    actions,
    transitions,
    ...(publication ? { publication: true } : {}),
    customActions: Object.fromEntries(
      remaining.map((action) => [action.name, { ...action, method: action.method.toUpperCase() }]),
    ),
  };
  const mod = {
    name,
    behavior,
    statuses: statuses || [],
    domain: raw.domain,
    iam: raw.iam,
    fields: fields.map((field) => ({
      ...field,
      ...(typeof raw.fields[field.name] === "object" ? { options: raw.fields[field.name] } : {}),
    })),
  };
  validateDocumentOperations(mod, "node:");
  const result = settings(raw);
  for (const operation of routes({ ...result, permissions, naming })) {
    if (operation.name === "unarchive") continue;
    if (
      operation.permission === permissions.read ||
      Object.values(permissions).includes(operation.permission)
    )
      throw Error("Keep the document permission distinct for " + operation.name + ".");
    permissions[operation.name] = operation.permission;
  }
  return result;
}

// These are framework-owned files. A marker alone cannot prove all required
// scope checks, byte verification and transactional audit code are installed.
const required = [
  "db/documentFiles.js",
  "db/documentRoutes.js",
  "audit/durable.js",
  "builders/buildMakeRepository.js",
  "builders/buildMakeRoutes.js",
  "utils/controllerCallback.js",
];

function supports(read) {
  return required.every((file) => {
    const shipped = fs.readFileSync(path.join(__dirname, "../templates/core", file), "utf8");
    return read(file) === shipped;
  });
}

function installed(core) {
  return supports((relative) => {
    try {
      const file = path.join(core, relative);
      const stat = fs.lstatSync(file);
      if (
        stat.isFile() &&
        stat.nlink === 1 &&
        stat.size < 1 << 20 &&
        fs.realpathSync(file) === path.join(fs.realpathSync(core), relative)
      )
        return fs.readFileSync(file, "utf8");
    } catch {
      // Missing, linked or unreadable runtime. Report the same upgrade path.
    }
  });
}

module.exports = { enabled, settings, routes, normalize, supports, installed };
