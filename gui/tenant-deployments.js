// Tenant deployments share trusted application source, never service state.
// The parent capability can open a deployment. A deployment cannot open a
// sibling, change its scope or publish changes to the shared source.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, randomBytes } = require("node:crypto");
const { readJSON, writeJSON, digest } = require("./settings");
const { UserError } = require("../utils/project");
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const part = (value) => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(value);
const fail = (message) => {
  throw new UserError(message);
};
const running = new Set();
function privateDir(dir, create = false) {
  if (create) fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || (process.platform !== "win32" && stat.mode & 0o077))
    fail("Use a private deployment folder.");
  return dir;
}
function directory(parent, id) {
  if (typeof id !== "string" || !uuid.test(id)) fail("Select an existing tenant.");
  return privateDir(path.join(privateDir(path.join(parent, "deployments")), id));
}
function ready(root, design) {
  if (design.enterprise || !design.modules.length) return false;
  const files =
    design.runtime === "go"
      ? [
          ["internal/core/tenant_scope.go", "KIMEPOP_TENANT_MODE"],
          ["internal/core/auth_http.go", "tenantScopeMatches(auth, claims)"],
        ]
      : [
          ["src/middleware/authenticate.js", "KIMEPOP_TENANT_MODE"],
          ["src/config/index.js", "process.env.KIMEPOP_TENANT_MODE === undefined"],
          ["src/core/iam/tenantScope.js", "function isolatedClaims("],
        ];
  return files.every(([name, marker]) => {
    const file = path.join(root, name);
    return (
      fs.existsSync(file) && fs.lstatSync(file).isFile() && fs.readFileSync(file, "utf8").includes(marker)
    );
  });
}
function readDeployment(parent, id) {
  const dir = directory(parent, id);
  const record = readJSON(path.join(dir, "deployment.json"), null);
  if (!record || record.id !== id || !part(record.tenant) || !part(record.purpose))
    fail("This deployment is missing or invalid. Check its private settings.");
  if (record.status === "running" && !running.has(dir)) record.status = "unconfirmed";
  return record;
}

function usesSigningOrFieldKey(config, secret) {
  return config?.values.JWT_SECRET === secret || config?.values.KIMEPOP_FIELD_KEY === secret;
}
function checkIndependentKey(dir, secret, usage = "signing") {
  const parent = path.dirname(path.dirname(dir));
  for (const id of fs.readdirSync(privateDir(path.dirname(dir)))) {
    if (!uuid.test(id) || id === path.basename(dir)) continue;
    const saved = readJSON(path.join(directory(parent, id), "settings.json"), null);
    if (usesSigningOrFieldKey(saved, secret))
      fail(
        usage === "field"
          ? "Use an independent field key for this deployment."
          : "Use an independent signing key for this deployment.",
      );
  }
}
function registry(root, read, consoleSession, child) {
  let pending;
  const cancelled = new Map();
  function cancel() {
    if (!pending) return;
    const { id, tenant } = pending.plan;
    pending = null;
    cancelled.set(id, { id, tenant, status: "cancelled" });
    if (cancelled.size > 32) cancelled.delete(cancelled.keys().next().value);
  }
  const storage = () => privateDir(path.join(consoleSession.directory(), "deployments"), true);
  function list() {
    const parent = consoleSession.directory();
    return fs
      .readdirSync(storage())
      .filter((id) => uuid.test(id))
      .map((id) => readDeployment(parent, id))
      .sort((a, b) => a.tenant.localeCompare(b.tenant));
  }
  function check(input, design) {
    const { tenant, purpose, secret, connection = "", owner = "" } = input;
    if (!part(tenant) || !part(purpose))
      fail(
        "Use a tenant and purpose starting with a letter, up to 63 letters, digits, hyphens or underscores.",
      );
    if (
      typeof secret !== "string" ||
      Buffer.byteLength(secret) < 32 ||
      secret.length > 256 ||
      /[\s\x00-\x1f]/.test(secret)
    )
      fail("Provide a private signing key of at least 32 bytes without spaces.");
    if (typeof connection !== "string" || typeof owner !== "string")
      fail("Review the service database connection.");
    const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
    if (!["sqlite", "mysql", "postgres", "mongodb"].includes(driver))
      fail("Use a supported service database.");
    if ((driver === "sqlite" && connection) || (driver !== "postgres" && owner))
      fail("Unexpected database settings.");
    if (!ready(root, design))
      fail("Create a module and upgrade this project's tenant checks before continuing.");
    const parent = consoleSession.directory();
    for (const item of list()) {
      if (item.tenant.toLowerCase() === tenant.toLowerCase())
        fail("This tenant already has a deployment or a pending operation. Check its status.");
      const config = readJSON(path.join(directory(parent, item.id), "settings.json"), null);
      if (usesSigningOrFieldKey(config, secret)) fail("Assign a different signing key to each tenant.");
    }
    const issuer = "urn:kimepop:" + tenant + ":issuer";
    const consumer = require("./admin").tenantConsumer(root, design, input);
    const audience = "urn:kimepop:" + tenant + ":service:" + (consumer.consumerService || design.name);
    if (audience.length > 128) fail("Shorten the tenant ID to fit the token audience.");
    return {
      tenant,
      purpose,
      issuer,
      audience,
      driver,
      service: design.name,
      runtime: design.runtime,
      ...consumer,
    };
  }
  function version(input) {
    return digest([
      input.revision,
      input.tenant,
      input.purpose,
      input.secret,
      input.connection || "",
      input.owner || "",
      input.consumerService || "",
    ]);
  }
  async function handle(input) {
    const { action, id } = input;
    if (action === "cancel") {
      if (input.confirmed !== true) fail("Confirm cancellation of this request.");
      if (pending?.plan.id === id && pending) cancel();
      if (cancelled.has(id)) return cancelled.get(id);
      fail("This request may already have arrived. Check its status.");
    }
    if (action === "status") {
      if (cancelled.has(id)) return cancelled.get(id);
      if (pending && pending.plan.id === id) return { id, tenant: pending.plan.tenant, status: "awaiting" };
      const parent = consoleSession.directory();
      const record = readDeployment(parent, id);
      if (record.status !== "unconfirmed") return record;
      const dir = directory(parent, id);
      if (running.has(dir)) return record;
      running.add(dir);
      // Reconcile a lost final receipt using the existing deployment and
      // read-only migration verifier. Never retry provisioning or apply.
      try {
        const instance = child(record);
        try {
          const { revision } = read();
          await instance.console.verifyDeploymentSchema();
          if (read().revision !== revision) return record;
          const recovered = {
            ...record,
            status: "complete",
            source: revision,
            reconciled: new Date().toISOString(),
          };
          writeJSON(path.join(dir, "deployment.json"), recovered);
          return recovered;
        } finally {
          await instance.console.close();
        }
      } catch {
        return record;
      } finally {
        running.delete(dir);
      }
    }
    const { design, revision } = read();
    if (design.enterprise) fail("An enterprise project uses the enterprise tenant policy.");
    if (action === "list")
      return {
        tenants: list(),
        ready: ready(root, design),
        canIssue: require("./tenant-identity").canIssue(root, design),
        ...(design.runtime === "node" && process.env.KIMEPOP_GUI_TENANT_OPERATIONS &&
          ["sqlite", "postgres"].includes(design.nodeDatabase) &&
          !design.modules.some((m) => m.domain === "iam") && { tenantOperations: true }),
        revision,
      };
    if (action === "open") {
      const record = readDeployment(consoleSession.directory(), id);
      if (record.status !== "complete" || !ready(root, design))
        fail("Verify the deployment and project before opening this tenant.");
      return record;
    }
    if (revision !== input.revision)
      fail("The project changed. Reopen the tenant directory before continuing.");
    if (action === "review") {
      cancel();
      const record = check(input, design);
      const id = randomUUID();
      const preview = await require("./tenant-storage").preview(record, input, consoleSession.env());
      const plan = { ...record, id, ...preview };
      cancel();
      pending = { plan, version: version(input) };
      return plan;
    }
    if (
      action !== "commit" ||
      input.confirmed !== true ||
      !pending ||
      pending.plan.id !== id ||
      pending.version !== version(input)
    )
      fail("Review the current tenant and connection before creating this deployment.");
    const { plan } = pending;
    if (check(input, design).consumerBinding !== plan.consumerBinding)
      fail("The consumer deployment changed. Review the tenant again.");
    // A permanent reservation is made before any external operation. An
    // interrupted deployment can be inspected without re-running DDL.
    const base = storage();
    try {
      fs.writeFileSync(path.join(base, digest(plan.tenant.toLowerCase()) + ".claim"), id, {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
    } catch {
      fail("This tenant is already reserved. Check the deployment directory.");
    }
    const dir = path.join(base, id);
    fs.mkdirSync(dir, { mode: 0o700 });
    const file = path.join(dir, "deployment.json");
    const record = { ...plan, status: "running", created: new Date().toISOString(), source: revision };
    writeJSON(file, record);
    pending = null;
    running.add(dir);
    try {
      const uri = plan.driver === "sqlite" ? path.join(dir, "service.db") : input.connection;
      const values = {
        AUTH_MODE: "jwt",
        TENANT_ID: plan.tenant,
        SERVICE_PURPOSE: plan.purpose,
        JWT_ISSUER: plan.issuer,
        JWT_AUDIENCE: plan.audience,
        JWT_SECRET: input.secret,
        JWT_REFRESH_SECRET: randomBytes(48).toString("base64url"),
        ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      };
      // Generate only for this new, isolated service. Reopening or reconciling a
      // deployment must use its original field key to read existing ciphertext.
      if (design.modules.some((m) => m.fields?.some((f) => f.type === "encrypted")))
        values.KIMEPOP_FIELD_KEY = randomBytes(32).toString("base64");
      const config = {
        values,
        active: id,
        profiles: [{ id, name: "Tenant " + plan.tenant, uri, driver: plan.driver }],
        binding: {
          tenant: plan.tenant,
          issuer: plan.issuer,
          audience: plan.audience,
          purpose: plan.purpose,
          profile: id,
          isolated: true,
        },
      };
      config.binding.scope = require("./settings").tenantScope(config, design, root);
      writeJSON(path.join(dir, "settings.json"), config);
      await require("./tenant-storage").provision(plan, input, dir, consoleSession.env());
      if (revision !== read().revision) fail("Source changed while initializing tenant.");
      const instance = child(plan);
      try {
        const invoke = (body) => instance.console.handle("database", body);
        const settings = await invoke({ action: "read" });
        const review = await invoke({
          action: "prepare",
          operation: "initialize",
          revision: settings.revision,
        });
        const outcome = await invoke({
          action: "commit",
          id: review.id,
          confirmed: true,
          revision: settings.revision,
        });
        if (outcome.status !== "complete")
          fail("Initialization is incomplete. Inspect this tenant before proceeding.");
      } finally {
        await instance.console.close();
      }
      record.source = read().revision;
      record.status = "complete";
    } catch {
      record.status = "unconfirmed";
    } finally {
      running.delete(dir);
      writeJSON(file, record);
    }
    return record;
  }
  return { handle };
}
module.exports = { registry, ready, directory, readDeployment, checkIndependentKey };
