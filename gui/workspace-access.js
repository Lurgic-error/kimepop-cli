// An explicitly opened workspace may establish one local trust domain.
// A project session alone never reads another service's credentials.
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { UserError } = require("../utils/project");
const settings = require("./settings");
const { digest } = settings;
const worker = require("./operation-worker");
const { exclusive } = require("./operation-backups");
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const revision = /^[a-f0-9]{64}$/;
const modes = ["development", "test", "local"];
const protectedKey =
  /^(AUTH_|JWT_|OIDC_|TENANT_|SERVICE_(PURPOSE|SUBJECTS)$|PURPOSE$|KIMEPOP_(TENANT|IAM|VAULT|CONSOLE_(IAM|KEY|CERT|CA)|LDAP|ACCOUNT|OIDC|SESSION|AUTH|FIELD_KEYS|WORKLOAD|SCIM|SETTINGS)|DATABASE_URL_FILE$|ENCRYPTION_KEY$)/i;
const signed = ["AUTH_MODE", "JWT_SECRET", "JWT_ISSUER", "JWT_AUDIENCE"];
const fail = (message) => {
  throw new UserError(message);
};
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
function validate(d) {
  const shapes = {
    list: "action revision",
    review: "action revision name",
    apply: "action revision name review changeId confirmed",
    status: "action revision name changeId",
  };
  const shape = d && typeof d.action === "string" && Object.hasOwn(shapes, d.action) && shapes[d.action];
  if (
    !shape ||
    Object.keys(d).sort().join(" ") !== shape.split(" ").sort().join(" ") ||
    typeof d.revision !== "string" ||
    !revision.test(d.revision) ||
    (d.action !== "list" && (typeof d.name !== "string" || !/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(d.name))) ||
    (shape.includes("changeId") && (typeof d.changeId !== "string" || !uuid.test(d.changeId))) ||
    (d.action === "apply" && (d.confirmed !== true || typeof d.review !== "string" || !uuid.test(d.review)))
  )
    fail("Review the exact service and confirm local sign-in.");
}
function directory(dir) {
  const s = fs.lstatSync(dir, { bigint: true });
  if (!s.isDirectory() || fs.realpathSync(dir) !== dir) fail("Reopen the original workspace.");
  return [dir, String(s.dev), String(s.ino), String(s.birthtimeNs)];
}
function scope(dir, design, owner) {
  const services = path.dirname(dir);
  if (
    path.basename(services) !== "services" ||
    path.basename(dir) !== design.name ||
    typeof owner !== "string" ||
    !/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(owner)
  )
    fail("Check the original workspace and identity service.");
  const root = path.dirname(services);
  // Bind to the same issuer configuration without reading sibling code.
  // Module lists and unrelated services can legitimately change over time.
  const identity = settings
    .readJSON(path.join(root, "services.json"), null)
    ?.services?.find((s) => s.name === owner && s.identity);
  if (!identity) fail("Check the workspace identity service.");
  const domain = digest([
    directory(root),
    directory(services),
    directory(path.join(services, owner)),
    identity.runtime,
    identity.database,
  ]);
  const target = digest([
    domain,
    directory(dir),
    design.runtime,
    design.runtime === "go" ? design.database : design.nodeDatabase,
  ]);
  return {
    target,
    issuer: "local." + owner + "." + domain.slice(0, 24),
    audience: "local.services." + domain.slice(0, 24),
  };
}
function proof(record, values) {
  return digest([
    record.target,
    record.owner,
    record.keyDigest,
    record.changeId,
    record.revision,
    ...signed.map((k) => values[k]),
  ]);
}
function localFile(dir) {
  const file = path.join(dir, ".env");
  const s = stat(file);
  if (!s) return {};
  if (!s.isFile() || s.nlink !== 1 || s.size > 256 * 1024) fail("Check the local environment file.");
  return require("dotenv").parse(fs.readFileSync(file));
}
function external(env) {
  return Object.keys(env).some(
    (k) => protectedKey.test(k) || (/^(APP_ENV|NODE_ENV)$/i.test(k) && !modes.includes(env[k])),
  );
}
function valid(record, values, context, owner) {
  return (
    record &&
    !record.retired &&
    record.target === context.target &&
    record.owner === owner &&
    record.keyDigest === digest(values.JWT_SECRET || "") &&
    record.proof === proof(record, values) &&
    values.AUTH_MODE === "jwt" &&
    values.JWT_ISSUER === context.issuer &&
    values.JWT_AUDIENCE === context.audience &&
    typeof values.JWT_SECRET === "string" &&
    /^[A-Za-z0-9_-]{64}$/.test(values.JWT_SECRET)
  );
}
// A path can be reused after a checkout is moved. Never give a replacement
// directory a key minted for the old service, even if its manifest is identical.
function assertIdentity(dir, snap, c) {
  const marker = c.workspaceAccess;
  // A manually provisioned replacement key is independent. Re-entering the
  // original key keeps the local-only guard without re-enabling enrollment.
  if (marker.retired && marker.keyDigest !== digest(c.values.JWT_SECRET || "")) return;
  const owner = snap.membership?.owner;
  const context = owner && scope(dir, snap.design, owner);
  if (
    snap.design.enterprise ||
    snap.deployment ||
    !owner ||
    marker.target !== context.target ||
    (!marker.retired && !valid(marker, c.values, context, owner)) ||
    external(process.env) ||
    external(localFile(dir))
  )
    fail("Local sign-in no longer matches this workspace. Check its original services and environment.");
}
function active(stateDir, locked) {
  if (require("./migration-history")(stateDir).busy() || stat(path.join(stateDir, "worker.lock")))
    return true;
  return !locked && ["database-operation.lock", "operations.lock"].some((k) => stat(path.join(stateDir, k)));
}
function load(source) {
  const { dir, snap } = source;
  const stateDir = require("./console")(dir, [], () => snap).directory();
  const root = path.dirname(path.dirname(dir));
  const relative = path.relative(root, fs.realpathSync(stateDir));
  if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))
    fail("Keep private console settings outside the workspace.");
  const s = stat(path.join(stateDir, "settings.json"));
  if (s && (!s.isFile() || s.nlink !== 1 || (process.platform !== "win32" && s.mode & 0o077)))
    fail("Use private service settings.");
  const service = settings({ root: dir, stateDir, read: () => snap });
  return { stateDir, service, config: service.config() };
}
const blocked = (reason) => ({ status: "blocked", reason });
function describe(source, owner, locked) {
  try {
    const { dir, snap } = source;
    const { design } = snap;
    const context = scope(dir, design, owner);
    const { stateDir, service, config } = load(source);
    const tenants = path.join(stateDir, "deployments");
    if (
      snap.deployment ||
      snap.membership?.owner !== owner ||
      config.binding ||
      (stat(tenants) && (!stat(tenants).isDirectory() || fs.readdirSync(tenants).length))
    )
      return blocked("Use the service’s deployment settings.");
    if (active(stateDir, locked) || stat(path.join(dir, ".kimepop.lock")))
      return blocked("Stop " + design.name + " and its active jobs before setup.");
    const own = design.name === owner;
    const marked = valid(config.workspaceAccess, config.values, context, owner);
    const inherited = localFile(dir);
    if (
      external(process.env) ||
      external(inherited) ||
      (config.policy && !(own && marked)) ||
      (config.workspaceAccess && !marked) ||
      Object.keys(config.values).some((k) => protectedKey.test(k) && !(marked && signed.includes(k)))
    )
      return { status: "manual", reason: "Keep existing sign-in settings. Manage them in this service." };
    const current = service.snapshot();
    if (current.oidcAccess)
      return { status: "manual", reason: "Manage OpenID Connect in this service’s Environment." };
    if (own && !current.policy) return blocked("Upgrade the identity service before local setup.");
    return {
      ...context,
      stateDir,
      service,
      config,
      settingsRevision: current.revision,
      status: marked ? "ready" : "available",
      stamp: digest([current.revision, context, inherited, process.env.NODE_ENV, process.env.APP_ENV]),
    };
  } catch {
    return blocked("Check this service’s private settings and local environment.");
  }
}
function policy(view, sources, name, locked = false) {
  const owner = view.services.find((s) => s.identity)?.name;
  if (!owner) return blocked("Set up an identity service first.");
  if (view.enterprise || view.drift) return blocked("Check the workspace and its identity service.");
  const target = describe(sources.get(name), owner, locked);
  if (name === owner || !target.service) return target;
  const issuer = describe(sources.get(owner), owner, locked);
  if (issuer.status === "available" && target.status === "available")
    return { status: "needsIssuer", reason: "Set up " + owner + " first." };
  if (issuer.status !== "ready")
    return blocked(
      issuer.status === "blocked" ? issuer.reason : "Check local sign-in in " + owner + " first.",
    );
  if (target.status === "ready" && target.config.values.JWT_SECRET !== issuer.config.values.JWT_SECRET)
    return blocked("Review the service’s signing settings.");
  return { ...target, stamp: digest([target.stamp, issuer.stamp]), source: issuer };
}
async function protect(entries, commit) {
  const locks = [];
  try {
    for (const e of entries) {
      const file = path.join(e.stateDir, "operations.lock");
      const token = randomUUID();
      worker.takeLock(file, token);
      locks.push({ file, token });
    }
    return await (entries.length === 1 ? commit() : exclusive(entries[1].stateDir, commit));
  } finally {
    for (const { file, token } of locks.reverse())
      if (worker.ownerOf(file)?.token === token) fs.unlinkSync(file);
  }
}
module.exports = function workspaceAccess({ root, inspect }) {
  const requests = new Map();
  let pending;
  function get(d, locked = false) {
    const { view, sources } = inspect();
    if (view.revision !== d.revision || stat(path.join(root, ".kimepop-workspace.lock")))
      fail("Refresh the changed workspace and review the service again.");
    if (!sources.has(d.name)) fail("Choose a named workspace service.");
    const owner = view.services.find((s) => s.identity)?.name;
    const target = policy(view, sources, d.name, locked);
    if (target.status !== "available") fail("Review the current service settings before setup.");
    return { ...target, owner };
  }
  function status(d) {
    const known = requests.get(d.changeId);
    if (known && (known.name !== d.name || known.revision !== d.revision)) return { status: "unknown" };
    try {
      const { view, sources } = inspect();
      if (!sources.has(d.name)) return { status: "unknown" };
      const { config } = load(sources.get(d.name));
      const marker = config.workspaceAccess;
      if (marker?.changeId === d.changeId) {
        if (marker.revision !== d.revision) return { status: "unknown" };
        if (marker.retired || view.revision !== d.revision || config.latestChange !== d.changeId)
          return { status: "newer" };
        const source = sources.get(d.name);
        const owner = view.services.find((s) => s.identity)?.name;
        if (!valid(marker, config.values, scope(source.dir, source.snap.design, owner), owner))
          return { status: "unknown" };
        return { status: "saved" };
      }
      if (config.changes?.some((e) => e.id === d.changeId)) return { status: "unknown" };
      return { status: known?.status === "saved" ? "unknown" : known?.status || "unreceived" };
    } catch {
      return { status: "unknown" };
    }
  }
  return async function access(d) {
    validate(d);
    if (d.action === "status") return status(d);
    if (d.action === "list") {
      const { view, sources } = inspect();
      if (view.revision !== d.revision) fail("Refresh the changed workspace.");
      const owner = view.services.find((s) => s.identity)?.name || null;
      return {
        owner,
        services: view.services.map(({ name }) => {
          const { status, reason } = policy(view, sources, name);
          return { name, status, ...(reason ? { reason } : {}) };
        }),
      };
    }
    if (d.action === "review") {
      const { stamp, owner, issuer, audience } = get(d);
      pending = { id: randomUUID(), name: d.name, revision: d.revision, stamp };
      return { id: pending.id, name: d.name, owner, issuer, audience };
    }
    const review = pending;
    if (
      !review ||
      d.review !== review.id ||
      d.name !== review.name ||
      d.revision !== review.revision ||
      requests.size >= 4096 ||
      status(d).status !== "unreceived"
    )
      fail("Review this service again or check the previous request.");
    pending = null;
    const request = { name: d.name, revision: d.revision, status: "running" };
    requests.set(d.changeId, request);
    let changes;
    try {
      const entry = get(d);
      changes = entry.service.changes;
      const write = () =>
        changes.run("settings", { action: "update", changeId: d.changeId }, () => {
          const current = get(d, true);
          if (current.stamp !== review.stamp || current.stateDir !== entry.stateDir)
            fail("Settings changed during review.");
          const { config, target, owner, issuer, audience, source } = current;
          Object.assign(config.values, {
            AUTH_MODE: "jwt",
            JWT_ISSUER: issuer,
            JWT_AUDIENCE: audience,
            JWT_SECRET: source ? source.config.values.JWT_SECRET : randomBytes(48).toString("base64url"),
          });
          const marker = {
            owner,
            target,
            revision: d.revision,
            changeId: d.changeId,
            keyDigest: digest(config.values.JWT_SECRET),
          };
          config.workspaceAccess = { ...marker, proof: proof(marker, config.values) };
          entry.service.save(current.settingsRevision, config, d.changeId);
        });
      await protect(entry.source ? [entry, entry.source] : [entry], write);
      request.status = "saved";
      return { status: "saved" };
    } catch {
      const receipt = status(d);
      if (
        receipt.status === "running" &&
        (!changes || !["saved", "newer", "unknown"].includes(changes.status(d).status))
      ) {
        request.status = "failed";
        fail("Sign-in was not changed. Refresh the workspace and review this service again.");
      }
      request.status = "unknown";
      throw Error("Check the saved sign-in status before continuing.");
    }
  };
};
module.exports.assertIdentity = assertIdentity;
