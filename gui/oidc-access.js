// A trusted local operator supplies one private profile per service. A GUI
// session may choose a subset of its grants. Only the managed API receives
// the client credentials. Never load code or discover an issuer in this host.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { UserError } = require("../utils/project");
const { checkProfile } = require("../templates/core/iam/oidcProfile");
const goProfile = require("./oidc-go");

const fields = new Set([
  "OIDC_DISCOVERY",
  "AUTH_MODE",
  "JWT_ISSUER",
  "JWT_AUDIENCE",
  "TENANT_ID",
  "SERVICE_PURPOSE",
  "SERVICE_SUBJECTS",
  "KIMEPOP_OIDC_CLIENT_ID",
  "KIMEPOP_OIDC_CLIENT_SECRET",
  "KIMEPOP_OIDC_PERMISSIONS",
  "KIMEPOP_OIDC_REDIRECT_URI",
]);
const assignments = "KIMEPOP_OIDC_ASSIGNED_MODULES";
// A review choice, never an operation, a token permission or a record ID.
const marker = "@assigned:";
const humanOnly = "@human-only";
const requireHuman = "KIMEPOP_OIDC_REQUIRE_HUMAN";
const fixed = new Set([...fields, assignments, requireHuman, "KIMEPOP_OIDC_CA_FILE", "JWT_SECRET", "JWT_REFRESH_SECRET", "PURPOSE"]);
const hash = (input) => createHash("sha256").update(input).digest("hex");
const own = (stat) =>
  process.platform === "win32" || ((stat.mode & 0o077) === 0 && stat.uid === process.getuid());
const safeObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

function checkHost(env) {
  if (Object.keys(env).some((k) => k.startsWith("KIMEPOP_OIDC_")))
    throw new UserError(
      "Use a separate OIDC profile for each service. Remove shared OIDC credentials before launching the console.",
    );
}

// The filename is derived solely from the opened canonical path. The file
// repeats the identity so copying or renaming a profile cannot rebind it.
function operatorFile(root, directory) {
  if (!path.isAbsolute(directory)) throw Error();
  const dir = fs.lstatSync(directory);
  if (!dir.isDirectory() || !own(dir)) throw Error();
  const real = fs.realpathSync(root);
  const store = fs.realpathSync(directory);
  if (store === real || store.startsWith(real + path.sep)) throw Error();
  return path.join(store, hash(real) + ".json");
}

function validate(data, real, design) {
  if (
    !safeObject(data) ||
    data.root !== real ||
    data.name !== design.name ||
    data.runtime !== design.runtime ||
    data.database !== (design.runtime === "go" ? design.database : design.nodeDatabase) ||
    Object.keys(data).length !== 5 ||
    !safeObject(data.environment) ||
    Object.entries(data.environment).some(
      ([k, v]) =>
        typeof v !== "string" ||
        (!fields.has(k) && !(design.runtime === "go" && k === "KIMEPOP_OIDC_CA_FILE") &&
          !(design.runtime === "node" && k === assignments)),
    )
  )
    throw Error();
  checkProfile(data.environment, design.runtime);
  for (const name of data.environment[assignments]?.split(" ") || []) {
    const targets = design.modules.filter(m => m.name === name);
    if (targets.length !== 1 || targets[0].behavior?.recordScope !== "assigned") throw Error();
  }
  return { data, ca: goProfile.providerRoot(data.environment.KIMEPOP_OIDC_CA_FILE) };
}

function readProfile(root, design, directory) {
  const real = fs.realpathSync(root);
  const file = operatorFile(real, directory);
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1 || !own(info) || info.size > 65536) throw Error();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== info.dev || opened.ino !== info.ino || !own(opened) || opened.size > 65536)
      throw Error();
    return validate(JSON.parse(fs.readFileSync(fd, "utf8")), real, design);
  } finally {
    fs.closeSync(fd);
  }
}

function supported(root, design, approvedRecords = false, needsHumanCheck = false) {
  const go = design.runtime === "go";
  if (
    (go
      ? !design.enterprise || !["sqlite", "postgres"].includes(design.database)
      : design.runtime !== "node" || design.enterprise) ||
    design.modules.some((m) => m.domain === "iam")
  )
    return "conflict";
  if (!go && approvedRecords && require("../utils/reviewProtection").staleInstalledScopes(root, design).length)
    return "upgrade";
  return (go ? goProfile.ready(root, design, needsHumanCheck) :
    require("../commands/upgradeIam").ready(root, approvedRecords, needsHumanCheck))
    ? "supported"
    : "upgrade";
}

function selection(list, permissions) {
  return (
    Array.isArray(list) &&
    list.length > 0 &&
    list.length <= permissions.length &&
    new Set(list).size === list.length &&
    list.every((k) => permissions.includes(k)) &&
    list.some((k) => !k.startsWith("@")) &&
    list.every((k) => !k.startsWith(marker) || list.some((op) => op.startsWith(k.slice(marker.length) + ":")))
  );
}

function inspect(root, design, current, deployment, inherited, staged) {
  const saved = current.oidcAccess;
  const directory = process.env.KIMEPOP_GUI_OIDC_DIR;
  if (saved === undefined && (!directory || deployment)) return;
  const problem = (source) => ({ public: { source } });
  const go = design.runtime === "go";
  if (deployment || (!go && design.runtime !== "node")) return problem("conflict");
  let profile, ca;
  try {
    if (directory) ({ data: profile, ca } = staged ?? readProfile(root, design, directory) ?? {});
  } catch {
    return problem("invalid");
  }
  if (!profile) return saved === undefined ? undefined : problem("missing");
  if (
    current.binding ||
    current.workspaceAccess ||
    current.policy ||
    Object.keys(current.values).some((k) => fixed.has(k)) ||
    [...fixed].some((k) => k !== "AUTH_MODE" && inherited[k] !== undefined) ||
    (inherited.AUTH_MODE && inherited.AUTH_MODE !== "jwt")
  )
    return problem("conflict");
  try {
    checkProfile({ ...inherited, ...profile.environment }, design.runtime);
  } catch {
    return problem("conflict");
  }
  const modules = profile.environment[assignments]?.split(" ") || [];
  const compatibility = supported(profile.root, design, modules.length > 0);
  if (compatibility !== "supported") return problem(compatibility);
  const permissions = profile.environment.KIMEPOP_OIDC_PERMISSIONS.split(" ");
  for (const name of modules) permissions.push(marker + name);
  // The subject list must stay private and intact. Hiding a machine's
  // identifier from the verifier would allow the ID to act as a person.
  const subjects = profile.environment.SERVICE_SUBJECTS;
  const machines = subjects ? subjects.split(" ").length : 0;
  if (machines) {
    if (supported(profile.root, design, modules.length > 0, true) === "supported") permissions.push(humanOnly);
    else if (Array.isArray(saved?.permissions) && saved.permissions.includes(humanOnly)) return problem("upgrade");
  }
  // Any operator change requires another explicit review. The digest binds
  // the complete profile (including credential rotation), never the UI state.
  const scope = hash(JSON.stringify([profile, ca]));
  const active = saved?.scope === scope && selection(saved.permissions, permissions);
  const source = active ? "local" : saved === undefined ? "available" : "changed";
  return {
    scope,
    go,
    environment: profile.environment,
    public: { source, permissions, selected: active ? saved.permissions : [], ...(machines && { machines }) },
  };
}

function update(access, current, permissions) {
  if (!access?.scope || !selection(permissions, access.public.permissions))
    throw new UserError("Choose one or more distinct permissions in the OIDC operator profile.");
  current.oidcAccess = {
    scope: access.scope,
    permissions: access.public.permissions.filter((k) => permissions.includes(k)),
  };
}

function protect(access, previous, next) {
  if (!access) return;
  if (
    [...fixed].some((k) => previous.values[k] !== next.values[k]) ||
    ["binding", "workspaceAccess", "policy"].some((k) => !isDeepStrictEqual(previous[k], next[k]))
  )
    throw new UserError(
      "The OIDC profile controls authentication and tenant settings. Use a dedicated consumer.",
    );
}

function apply(access, env, launch) {
  if (!access) return env;
  // Never let a project .env or a saved key select a second identity system.
  for (const key of fixed) delete env[key];
  env.AUTH_MODE = "jwt";
  if (!launch) return env;
  if (access.public.source !== "local")
    throw new UserError("Review OIDC permissions in Environment before starting this service.");
  const operations = access.public.selected.filter((item) => !item.startsWith("@"));
  const modules = access.public.selected.filter((item) => item.startsWith(marker)).map((item) => item.slice(marker.length));
  Object.assign(env, access.environment, { KIMEPOP_OIDC_PERMISSIONS: operations.join(" ") });
  if (access.public.selected.includes(humanOnly)) env[requireHuman] = "true";
  if (modules.length) env[assignments] = modules.join(" ");
  else delete env[assignments];
  try {
    checkProfile(env, access.go ? "go" : "node");
  } catch {
    throw new UserError("Resolve the OIDC launch configuration conflict before starting this service.");
  }
  return env;
}

module.exports = {
  checkHost,
  inspect,
  update,
  protect,
  apply,
  fixed,
  operatorFile,
  validate,
  readProfile,
  supported,
};
