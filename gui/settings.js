const fs = require("node:fs"),
  path = require("node:path");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const temporary = require("./temporary-access");
const traffic = require("./request-limits");
const oidc = require("./oidc-access");

// Protect the recovery key separately from the settings response. A local
// policy must never shadow an operator's externally provisioned policy.
const rules = {
  sessionLimit: [1, 100],
  idleMinutes: [1, 43200],
  passwordHistory: [0, 10],
  passwordLength: [12, 256],
};
function eligible(d, root) {
  return (
    !d.enterprise &&
    ["postgres", "sqlite", "mysql", "mongodb"].includes(d.runtime === "go" ? d.database : d.nodeDatabase) &&
    (d.runtime === "go" || (d.runtime === "node" && require("../commands/upgradeIam").supportsPolicy(root))) &&
    ["users", "roles", "sessions"].every((name) =>
      d.modules?.some((m) => m.name === name && m.domain === "iam"),
    )
  );
}
function updatePolicy(previous, policy, consoleOrigin) {
  if (
    !policy ||
    typeof policy.enableMfa !== "boolean" ||
    (previous?.mfaKey && !policy.enableMfa) ||
    Object.keys(policy).some((k) => !Object.hasOwn(rules, k) &&
      !["enableMfa", "passkeyOrigin", "temporaryRoles", "reviewDays"].includes(k))
  )
    throw new UserError("Check the account policy. Existing authentication keys must be preserved.");
  const values = {};
  for (const [key, [min, max]] of Object.entries(rules)) {
    if (!Number.isInteger(policy[key]) || policy[key] < min || policy[key] > max)
      throw new UserError("Check " + key + ". Enter a whole number from " + min + " to " + max + ".");
    values[key] = policy[key];
  }
  if (policy.enableMfa) values.mfaKey = previous?.mfaKey || randomBytes(32).toString("base64");
  if (previous?.passkeyOrigin) values.passkeyOrigin = previous.passkeyOrigin;
  // The listener sets consoleOrigin after validating the incoming Host and
  // Origin. Never infer it from a project setting or a proposed policy.
  if (Object.hasOwn(policy, "passkeyOrigin") && policy.passkeyOrigin !== values.passkeyOrigin) {
    const origin = policy.passkeyOrigin;
    if (
      origin !== consoleOrigin ||
      !/^https:\/\/localhost(:[1-9]\d{0,4})?$/.test(origin) ||
      !URL.canParse(origin) ||
      new URL(origin).origin !== origin
    )
      throw new UserError("Passkeys require this console’s exact HTTPS localhost origin.");
    values.passkeyOrigin = origin;
  }
  return values;
}
const publicKeys = [
  "AUTH_MODE",
  "TENANT_ID",
  "JWT_AUDIENCE",
  "JWT_ISSUER",
  "SERVICE_PURPOSE",
  "PURPOSE",
  "LOG_LEVEL",
  "PORT",
  "API_PREFIX",
  "JWT_TTL",
  "SERVICE_SUBJECTS",
];
const secretKeys = ["JWT_SECRET", "JWT_REFRESH_SECRET", "ENCRYPTION_KEY", "KIMEPOP_FIELD_KEY"];
function validFieldKey(value) {
  if (typeof value !== "string" || value.length !== 44) return false;
  const bytes = Buffer.from(value, "base64");
  return bytes.length === 32 && bytes.toString("base64") === value;
}

// Only configure a new local field key. Existing keys and external keyrings
// require a separate data migration, even for a local copy of a project.
function fieldProtection(design, env) {
  if (!design.modules?.some((m) => m.fields?.some((f) => f.type === "encrypted"))) return;
  if (
    design.runtime === "go" &&
    (design.enterprise ||
      env.KIMEPOP_FIELD_KEYS ||
      env.KIMEPOP_FIELD_KEYS_FILE ||
      Object.hasOwn(env, "KIMEPOP_VAULT_ADDR") ||
      env.KIMEPOP_VAULT_CIPHERTEXT ||
      env.KIMEPOP_VAULT_KEY ||
      env.KIMEPOP_VAULT_TOKEN ||
      env.KIMEPOP_VAULT_TOKEN_FILE)
  )
    return "external";
  if (!env.KIMEPOP_FIELD_KEY) return "required";
  return validFieldKey(env.KIMEPOP_FIELD_KEY) ? "configured" : "invalid";
}
function writeJSON(file, data) {
  const tmp = file + "." + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true });
  try {
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
function readJSON(file, initial) {
  try {
    if (!fs.lstatSync(file).isFile()) throw new UserError("Unsafe configuration file.");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return initial;
    throw e;
  }
}
const digest = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
// Standard profiles isolate one managed deployment per tenant. The database
// profile and generated service identity are part of that deployment.
function tenantScope(c, design, root) {
  const { profile, tenant, issuer, audience } = c.binding;
  const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
  const matches = c.profiles.filter((p) => p.id === profile);
  const connection = matches[0];
  const dedicated = (value) =>
    typeof value === "string" &&
    /^[A-Za-z0-9][\w.:/-]{0,127}$/.test(value) &&
    value.split(/[.:/]/).includes(tenant);
  if (!["go", "node"].includes(design.runtime) || design.enterprise)
    throw new UserError("Use deployment binding only for standard Go and Node.js services.");
  if (
    !profile ||
    c.active !== profile ||
    matches.length !== 1 ||
    connection.driver !== driver ||
    !connection.name ||
    !connection.uri
  )
    throw new UserError("This deployment requires its active named database connection.");
  if (typeof tenant !== "string" || !/^[a-zA-Z][\w-]{0,62}$/.test(tenant))
    throw new UserError(
      "Use a tenant ID starting with a letter, with letters, numbers, underscores or hyphens.",
    );
  if (!dedicated(issuer) || !dedicated(audience) || issuer === audience)
    throw new UserError(
      "Provide distinct issuer and audience names containing the tenant ID as a separate segment.",
    );
  const fixed = { AUTH_MODE: "jwt", TENANT_ID: tenant, JWT_ISSUER: issuer, JWT_AUDIENCE: audience };
  if (c.binding.isolated) {
    if (typeof c.binding.purpose !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(c.binding.purpose))
      throw new UserError("Restore the deployment purpose.");
    fixed.SERVICE_PURPOSE = c.binding.purpose;
  }
  if (Object.entries(fixed).some(([k, v]) => c.values[k] !== v))
    throw new UserError(
      "The tenant, authentication mode, issuer and audience are fixed for this deployment.",
    );
  const secret = c.values.JWT_SECRET;
  if (
    typeof secret !== "string" ||
    /[\s\x00-\x1f]/.test(secret) ||
    Buffer.byteLength(secret) < 32 ||
    secret.length > 2048
  )
    throw new UserError("Provide a private signing key of at least 32 bytes without spaces.");
  return digest([
    root,
    design.name,
    design.runtime,
    driver,
    profile,
    connection.name,
    connection.uri,
    tenant,
    issuer,
    audience,
    ...(c.binding.isolated ? ["isolated", c.binding.purpose] : []),
  ]);
}
module.exports = function settings({ root, stateDir, read, busy = () => false, deployment }) {
  const file = path.join(stateDir, "settings.json");
  const base = () => {
    if (deployment) {
      const safe = require("./operation-runtime").toolEnvironment(process.env);
      delete safe.CI;
      return {
        ...safe,
        APP_ENV: "development",
        NODE_ENV: "development",
        KIMEPOP_TENANT_MODE: "isolated",
        ...(deployment.driver === "mysql" && process.env.MYSQL_SERVER_PUBLIC_KEY_FILE
          ? { MYSQL_SERVER_PUBLIC_KEY_FILE: process.env.MYSQL_SERVER_PUBLIC_KEY_FILE }
          : {}),
      };
    }
    const local = path.join(root, ".env");
    const env = { ...process.env };
    delete env.KIMEPOP_GUI_TENANT_OPERATIONS;
    delete env.KIMEPOP_GUI_OIDC_DIR;
    for (const key of ["KIMEPOP_GUI_DEADLINE_DIR", "KIMEPOP_DEADLINE_URL", "KIMEPOP_DEADLINE_KEY",
      "KIMEPOP_DEADLINE_CA", "KIMEPOP_DELIVERY_KEY"]) delete env[key];
    if (fs.existsSync(local) && fs.lstatSync(local).isFile()) {
      for (const [key, value] of Object.entries(require("dotenv").parse(fs.readFileSync(local)))) {
        if (
          [
            ...publicKeys,
            ...secretKeys,
            "KIMEPOP_ACCOUNT_POLICY",
            "KIMEPOP_TRAFFIC_POLICY",
            "DATABASE_URL",
            "MONGO_URI",
            "MYSQL_SERVER_PUBLIC_KEY_FILE",
            "AUTH_MODE",
            "APP_ENV",
            "NODE_ENV",
            "DB_DRIVER",
          ].includes(key) &&
          env[key] === undefined
        )
          env[key] = value;
      }
    }
    return env;
  };
  const config = () => readJSON(file, { values: {}, profiles: [], active: "" });
  const identity = (c, inherited) => c.oidcAccess !== undefined || process.env.KIMEPOP_GUI_OIDC_DIR
    ? oidc.inspect(root, read().design, c, deployment, inherited || base())
    : undefined;
  const changes = require("./configuration-changes")(config, stateDir);
  function enforceBinding(c) {
    // Never fall through to the launch environment if a saved selection
    // disappeared or became ambiguous. The empty string is explicit.
    if (typeof c.active !== "string" || !Array.isArray(c.profiles))
      throw new UserError("Restore the selected database profile before continuing.");
    const ids = new Set();
    for (const profile of c.profiles) {
      if (
        !profile ||
        typeof profile.id !== "string" ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(profile.id) ||
        ids.has(profile.id)
      )
        throw new UserError("Restore a unique identifier for each saved database profile.");
      ids.add(profile.id);
    }
    if (c.active) {
      const selected = c.profiles.find((p) => p.id === c.active);
      const design = read().design;
      const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
      if (!selected || selected.driver !== driver || typeof selected.uri !== "string" || !selected.uri.trim())
        throw new UserError("Restore the original database profile for this project before continuing.");
    }
    if (
      deployment &&
      (!c.binding?.isolated ||
        c.binding.profile !== deployment.id ||
        c.binding.tenant !== deployment.tenant ||
        c.binding.purpose !== deployment.purpose ||
        c.binding.issuer !== deployment.issuer ||
        c.binding.audience !== deployment.audience ||
        !require("./tenant-deployments").ready(root, read().design))
    )
      throw new UserError("This deployment requires the original tenant settings and isolated runtime.");
    if (c.binding && tenantScope(c, read().design, root) !== c.binding.scope)
      throw new UserError("The bound project or database changed. Restore the original configuration.");
  }
  function env() {
    return resolveEnvironment(config(), base());
  }
  function serverEnvironment() {
    return resolveEnvironment(config(), base(), false, true);
  }
  function migrationEnvironment() {
    const c = config(), inherited = base(), access = identity(c, inherited);
    const values = resolveEnvironment(c, inherited, false, false, access);
    if (access && read().design.runtime === "go") {
      if (!access.go || access.public.source !== "local")
        throw new UserError("Review OIDC permissions in Environment before running enterprise migrations.");
      // Go's migration ledger is partitioned by tenant and service. It
      // never needs the discovery issuer, grant list or client credentials.
      values.TENANT_ID = access.environment.TENANT_ID;
      values.JWT_AUDIENCE = access.environment.JWT_AUDIENCE;
    }
    return values;
  }
  function oidcStatus() {
    const access = identity(config());
    if (!access) return;
    return {
      source: access.public.source,
      scope: access.public.source === "local" ? digest([access.scope, access.public.selected]) : undefined,
    };
  }
  function resolveEnvironment(c, inherited, reviewing = false, launch = false, access = identity(c, inherited)) {
    enforceBinding(c);
    if (c.workspaceAccess) require("./workspace-access").assertIdentity(root, read(), c);
    const connection = c.profiles.find((p) => p.id === c.active);
    const result = { ...inherited, ...c.values };
    if (c.requestLimits !== undefined && !reviewing) {
      const limits = traffic.describe(root, read().design.runtime, c, inherited);
      traffic.check(limits.source);
      result.KIMEPOP_TRAFFIC_POLICY = JSON.stringify(limits.limits);
    }
    if (c.policy) {
      if (result.KIMEPOP_ACCOUNT_POLICY)
        throw new UserError(
          "Account policy conflict. Reconcile the launch environment with the saved local policy before restarting.",
        );
      const design = read().design;
      if (!eligible(design, root) || (c.policy.temporaryRoles && design.runtime === "node" &&
        !require("../commands/upgradeIam").ready(root)))
        throw new UserError("The saved account policy requires its original IAM service and policy sources.");
      result.KIMEPOP_ACCOUNT_POLICY = JSON.stringify(c.policy);
    }
    if (connection) {
      result.DATABASE_URL = connection.uri;
      if (connection.driver === "mongodb") result.MONGO_URI = connection.uri;
      result.DB_DRIVER = connection.driver;
    }
    if (!result.DATABASE_URL) {
      const d = read().design;
      if ((d.runtime === "go" ? d.database : d.nodeDatabase) === "sqlite")
        result.DATABASE_URL = path.join(root, "app.db");
    }
    return oidc.apply(access, result, launch);
  }
  function snapshot() {
    const c = config(),
      inherited = base(),
      access = identity(c, inherited),
      merged = resolveEnvironment(c, inherited, true, false, access),
      { design } = read();
    const requestLimits = traffic.describe(root, design.runtime, c, inherited);
    const values = Object.fromEntries(
      publicKeys.filter((k) => merged[k] !== undefined).map((k) => [k, merged[k]]),
    );
    const secrets = secretKeys.filter((k) => !!merged[k]);
    const protection = fieldProtection(design, merged);
    let policy;
    if (eligible(design, root)) {
      if (c.policy) {
        policy = { enabled: true, enableMfa: Boolean(c.policy.mfaKey) };
        if (c.policy.passkeyOrigin) policy.passkeyOrigin = c.policy.passkeyOrigin;
        if (c.policy.temporaryRoles) {
          policy.temporaryRoles = c.policy.temporaryRoles;
          policy.reviewDays = c.policy.reviewDays || 0;
        }
        for (const k of Object.keys(rules)) policy[k] = c.policy[k];
      } else policy = merged.KIMEPOP_ACCOUNT_POLICY ? { external: true } : { enabled: false };
    }
    // Only an embedded issuer may generate its own independent signing key.
    // Consumers and standalone issuers must coordinate a shared key. Never
    // read mounted credentials or return a filesystem path to the editor.
    const signing =
      access ? "oidc" : design.runtime === "go" && merged.JWT_SECRET_FILE
        ? "mounted"
        : c.binding
          ? "bound"
          : !policy || fs.existsSync(path.join(root, ".kimepop", "consumer-permissions.json"))
            ? "shared"
            : "local";
    return {
      policy,
      requestLimits,
      ...(access && { oidcAccess: access.public }),
      ...(protection && { fieldProtection: protection }),
      ...(policy && !policy.external && { temporaryPermissions: temporary.catalog(root, design) }),
      signing,
      tenantReceipt: c.tenantReceipt,
      binding: c.binding && {
        tenant: c.binding.tenant,
        issuer: c.binding.issuer,
        audience: c.binding.audience,
        profile: c.binding.profile,
        ...(c.binding.isolated ? { isolated: true, purpose: c.binding.purpose } : {}),
      },
      revision: digest([
        c,
        signing,
        merged.KIMEPOP_ACCOUNT_POLICY,
        merged.KIMEPOP_TRAFFIC_POLICY,
        requestLimits.source,
        ...(access ? [access.scope, access.public.source] : []),
        protection,
        values,
        secretKeys.map((k) => merged[k]),
        merged.DATABASE_URL,
        merged.MONGO_URI,
      ]),
      values,
      secrets,
      overrides: Object.keys(c.values),
      profiles: c.profiles.map(({ id, driver, name }) => ({ id, name, driver })),
      active: c.active,
    };
  }
  function save(revision, c, changeId, updatesFieldKey = false) {
    if (busy()) throw new UserError("Stop active project processes before changing settings.");
    const current = snapshot();
    if (revision !== current.revision)
      throw new UserError("Settings changed. Reload the saved settings before editing.");
    const previous = config();
    oidc.protect(identity(previous), previous, c);
    if (updatesFieldKey || c.values.KIMEPOP_FIELD_KEY !== previous.values.KIMEPOP_FIELD_KEY) {
      if (current.fieldProtection !== "required")
        throw new UserError("Preserve the existing field key. Key rotation requires a reviewed migration.");
      if (!validFieldKey(c.values.KIMEPOP_FIELD_KEY))
        throw new UserError("Use exactly 32 bytes encoded as standard Base64 for field encryption.");
      if (deployment)
        require("./tenant-deployments").checkIndependentKey(stateDir, c.values.KIMEPOP_FIELD_KEY, "field");
    }
    if (current.fieldProtection && secretKeys.some((k) => previous.values[k] !== c.values[k])) {
      const next = { ...base(), ...c.values };
      if (
        next.KIMEPOP_FIELD_KEY &&
        secretKeys.some((k) => k !== "KIMEPOP_FIELD_KEY" && next[k] === next.KIMEPOP_FIELD_KEY)
      )
        throw new UserError("Use a different key for field encryption and each application secret.");
    }
    if (current.signing === "mounted" && c.values.JWT_SECRET !== previous.values.JWT_SECRET)
      throw new UserError("The signing key comes from a mounted file. Update it at its source.");
    if (previous.binding && digest(previous.binding) !== digest(c.binding || null))
      throw new UserError("This project copy is already bound. Use another copy for a different tenant.");
    // A manual rotation breaks the local enrollment. Re-entering a previous
    // value must never make a manually configured key eligible for copying.
    if (
      previous.workspaceAccess &&
      ["AUTH_MODE", "JWT_SECRET", "JWT_ISSUER", "JWT_AUDIENCE"].some(
        (k) => c.values[k] !== previous.values[k],
      )
    )
      c.workspaceAccess = { ...previous.workspaceAccess, retired: true };
    enforceBinding(c);
    changes.commit(c, changeId);
    writeJSON(file, c);
    return snapshot();
  }
  function handle({
    action,
    revision,
    values,
    confirmed,
    policy,
    requestLimits,
    oidcPermissions,
    consoleOrigin,
    tenant,
    issuer,
    audience,
    profile,
    secret,
    attempt,
    changeId,
  }) {
    if (action === "read") return snapshot();
    if (attempt !== undefined && (typeof attempt !== "string" || !/^[a-f0-9-]{36}$/.test(attempt)))
      throw new UserError("Invalid deployment receipt.");
    if (action === "bind-tenant" && confirmed === true) {
      const c = config();
      if (identity(c)) throw new UserError("Use a separate service for OIDC and local tenant deployments.");
      if (c.binding) throw new UserError("This project already has a dedicated tenant deployment.");
      c.tenantReceipt = attempt;
      c.binding = { tenant, issuer, audience, profile };
      Object.assign(c.values, {
        AUTH_MODE: "jwt",
        TENANT_ID: tenant,
        JWT_ISSUER: issuer,
        JWT_AUDIENCE: audience,
        JWT_SECRET: secret,
      });
      c.binding.scope = tenantScope(c, read().design, root);
      return save(revision, c);
    }
    if (
      action !== "update" ||
      confirmed !== true ||
      !values ||
      Array.isArray(values) ||
      typeof values !== "object"
    )
      throw new UserError("Confirm the settings to save.");
    const c = config();
    const access = identity(c);
    if (access && (policy !== undefined || Object.keys(values).some(key => oidc.fixed.has(key))))
      throw new UserError("Authentication and tenant settings are fixed by the OIDC operator profile.");
    if (oidcPermissions !== undefined) oidc.update(access, c, oidcPermissions);
    if (deployment && Object.hasOwn(values, "PURPOSE"))
      throw new UserError("Use the configured tenant service purpose.");
    for (const [key, value] of Object.entries(values)) {
      if (
        ![...publicKeys, ...secretKeys].includes(key) ||
        typeof value !== "string" ||
        /[\x00-\x1f]/.test(value) ||
        value.length > 2048
      )
        throw new UserError("Invalid environment setting.");
      if (key === "KIMEPOP_FIELD_KEY") {
        // save() checks against the current service, including explicit clears.
        c.values[key] = value;
        continue;
      }
      if (value === "") {
        delete c.values[key];
        continue;
      }
      if (
        (key === "AUTH_MODE" && value !== "jwt") ||
        (key === "PORT" && (!/^\d{1,5}$/.test(value) || Number(value) < 1024 || Number(value) > 65535)) ||
        (key === "API_PREFIX" &&
          (!/^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(value) || /^\/docs(\/|$)/i.test(value))) ||
        (key === "LOG_LEVEL" && !["silent", "error", "warn", "info", "debug", "trace"].includes(value)) ||
        (["TENANT_ID", "JWT_AUDIENCE", "SERVICE_PURPOSE", "PURPOSE"].includes(key) &&
          !/^[\w.:-]{1,128}$/.test(value)) ||
        (secretKeys.includes(key) && Buffer.byteLength(value) < 32)
      )
        throw new UserError("Check " + key + ". Use a valid value for the selected service.");
      c.values[key] = value;
    }
    if (requestLimits !== undefined)
      traffic.update(root, read().design.runtime, c, base(), requestLimits);
    if (policy !== undefined) {
      const inherited = base();
      if (!eligible(read().design, root) || inherited.KIMEPOP_ACCOUNT_POLICY)
        throw new UserError(
          "Only supported local IAM services without an external account policy can configure this setting.",
        );
      if (
        read().design.runtime === "node" &&
        ((c.values.AUTH_MODE || inherited.AUTH_MODE) !== "jwt" ||
          Buffer.byteLength(c.values.JWT_SECRET || inherited.JWT_SECRET || "") < 32)
      )
        throw new UserError("Choose JWT authentication and configure a signing secret of at least 32 bytes.");
      if ((c.values.AUTH_MODE || inherited.AUTH_MODE || "jwt") !== "jwt")
        throw new UserError("Choose JWT authentication to enable local account policy.");
      const next = updatePolicy(c.policy, policy, consoleOrigin);
      temporary.applyPolicy(root, read().design, next, c.policy, policy);
      c.policy = next;
    }
    if (c.binding && Object.hasOwn(values, "JWT_SECRET")) {
      if (deployment) require("./tenant-deployments").checkIndependentKey(stateDir, values.JWT_SECRET);
      if (attempt && values.JWT_SECRET === config().values.JWT_SECRET)
        throw new UserError("Use a new signing key for rotation.");
      c.tenantReceipt = attempt;
    }
    return save(revision, c, changeId, Object.hasOwn(values, "KIMEPOP_FIELD_KEY"));
  }
  return { config, save, env, serverEnvironment, migrationEnvironment, oidcStatus, snapshot, handle, base, changes };
};
Object.assign(module.exports, { writeJSON, readJSON, digest, tenantScope });
