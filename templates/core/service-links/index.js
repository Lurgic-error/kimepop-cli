const { readFileSync, lstatSync } = require("node:fs");
const path = require("node:path");
const { verifyAccessToken } = require("../iam/tokens");
const { contracts, principal, permits } = require("./contract");
const { randomHex, traceContext, validId, validPayload } = require("./transport");
const { ConflictError, ValidationError, AuthorizationError } = require("../builders/errors/types");

const events = {
  create: "CREATED",
  update: "UPDATED",
  delete: "DELETED",
  archive: "ARCHIVED",
  restore: "RESTORED",
  changeStatus: "STATUS_CHANGED",
};

function locateModule(modules, key, prefix) {
  let scope = modules;
  let module,
    route = prefix;
  for (const part of key.split("/")) {
    if (!scope || !Object.hasOwn(scope, part)) throw Error("Unknown integration module.");
    module = scope[part];
    route += "/" + (module.basePath || part);
    scope = module.subModules;
  }
  return { module, route };
}

function authScope(req, config) {
  const actor = req.user || {};
  let claims = actor;
  if (config.auth.mode !== "dev") {
    const token = (req.get("authorization") || "").replace(/^Bearer /, "");
    // A minimal actor snapshot may omit tenant fields. Obtain those from
    // the signed claims, without forwarding a token to a business service.
    claims = process.env.OIDC_DISCOVERY === "true" ? require("../iam/oidc").verifiedPrincipal(req) : verifyAccessToken(token, {
      secret: config.auth.jwtSecret,
      issuer: config.auth.jwtIssuer,
      audience: config.auth.jwtAudience,
    });
    if ((claims.userId ?? claims.sub) !== actor.userId) throw Error();
    if (
      String(actor.userId).startsWith("service:") &&
      ((Object.hasOwn(claims, "sub") && claims.sub !== actor.userId) ||
        (Object.hasOwn(claims, "principalType") && claims.principalType !== "service"))
    )
      throw Error();
  }
  const value = (...keys) => {
    const values = keys.flatMap((k) =>
      [actor, claims].filter((row) => Object.hasOwn(row, k)).map((row) => row[k]),
    );
    if (values.some((v) => typeof v !== "string" || v !== values[0])) throw Error();
    return values[0] || "";
  };
  const tenant = value("tenant", "tenantId", "tenant_id", "kpTenant");
  if (String(actor.userId).startsWith("service:")) {
    const purpose = value("purpose", "servicePurpose", "service_purpose", "kpPurpose");
    if (
      purpose !== (process.env.SERVICE_PURPOSE || "") ||
      (process.env.TENANT_ID && tenant !== process.env.TENANT_ID)
    )
      throw Error();
  }
  return {
    tenant,
    org: value("organizationId", "organization", "orgId", "organization_id", "org_id"),
    exp: claims.exp,
  };
}

function mount(app, config, modules) {
  const file = path.resolve(__dirname, "../../../integrations/contracts.json");
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.size > 32 * 1024 * 1024)
    throw Error("Cannot read service integration contracts.");
  const cfg = contracts(JSON.parse(readFileSync(file, "utf8")));
  const senders = [],
    receivers = new Map();
  for (const link of cfg.integrations) {
    if (!link.enabled) continue;
    if (link.source === cfg.service) {
      const { module, route } = locateModule(modules, link.sourceModule, config.app.apiPrefix);
      if (!module.repository || !module.permissions?.[link.trigger])
        throw Error("Unknown integration trigger.");
      senders.push({ link, route: route.toLowerCase() });
    } else if (link.target === cfg.service) {
      if (link.externalWebhook) continue;
      const { module, route } = locateModule(modules, link.targetModule, config.app.apiPrefix);
      if (!module.repository || route !== link.path || module.permissions?.create !== link.permission)
        throw Error("Integration target does not match the generated create route and permission.");
      receivers.set(link.id, link);
    } else throw Error("Unexpected service in integration contracts.");
  }

  const worker = require("./worker").createWorker(cfg);
  app.get("/_kimepop/integrations", worker.monitor);
  app.get("/_kimepop/integrations/redrive/:request", worker.redrive);
  app.post("/_kimepop/integrations/redrive", worker.redrive);
  app.locals.serviceLinks = { begin };
  if (senders.length) worker.start();

  function begin(req) {
    const id = req.get("x-kimepop-integration");
    const machine = id !== undefined || String(req.user?.userId || "").startsWith("service:");
    // Express mounts preserve the requested case even on case-insensitive
    // routers. Fold producer paths only. The signed receiver stays exact.
    const sourcePath = req.baseUrl?.toLowerCase();
    const matched = senders.filter(({ route }) => sourcePath === route);
    if (!machine && (req.method === "GET" || !matched.length)) return;
    let scope;
    try {
      scope = authScope(req, config);
    } catch {
      throw new AuthorizationError();
    }
    const { traceId: trace, parentSpanId } = traceContext(req.get("traceparent"));
    if (!machine) {
      const sources = matched
        .map(({ link }) => link)
        .filter((link) => !link.afterDelivery && permits(link, scope.tenant, scope.org));
      if (!sources.length) return;
      return createExchange(worker, require("../logging/traceMonitor").requestTrace(req) || trace, sources);
    }
    const link = receivers.get(id);
    const expectedTopic = link?.protocol === "event" ? link.topic : "";
    if (
      !link ||
      config.auth.mode === "dev" ||
      !Number.isFinite(scope.exp) ||
      req.user?.userId !== principal(link) ||
      req.user.permissions?.length !== 1 ||
      req.user.permissions[0] !== link.permission ||
      req.method !== link.method ||
      req.originalUrl !== link.path ||
      !permits(link, scope.tenant, scope.org) ||
      req.get("x-kimepop-version") !== String(link.version) ||
      req.get("x-kimepop-source") !== link.source ||
      req.get("x-kimepop-tenant") !== (link.tenant || "default") ||
      (req.get("x-kimepop-organization") || "") !== link.organization ||
      (req.get("x-kimepop-topic") || "") !== expectedTopic ||
      (req.get("x-kimepop-queue") || "") !== (link.protocol === "queue" ? link.topic : "")
    )
      throw new AuthorizationError();
    const key = req.get("idempotency-key");
    if (!validId(key) || !req.is("application/json") || !validPayload(link, req.body))
      throw new ValidationError("Check mapped fields and delivery ID.");
    const followers = matched.map(entry => entry.link).filter(next =>
      next.afterDelivery === link.id+"@"+link.version && permits(next,scope.tenant,scope.org));
    return createExchange(worker, trace, followers, worker.incoming(link, key, req.body, parentSpanId));
  }
}

// Idempotency is enforced inside the same repository transaction as
// insertion. A replay returns only a receipt. It never exposes a record.
function createExchange(worker, trace, sources, incoming) {
  let replay = false,
    accepted = false;
  const queued = new Map();
  return {
    needsPrevious: sources.some((link) => link.trigger === "delete"),
    async check(session, model, action) {
      if (!incoming) return;
      const metadata = model.schema?.$kimepopIntegration;
      if (
        action !== "CREATED" ||
        metadata?.module !== incoming.link.targetModule ||
        incoming.link.mappings.some((m) => !metadata.write.includes(m.to))
      )
        throw new AuthorizationError();
      const seen = await worker.check(session, incoming);
      if (seen) {
        replay = true;
        throw new ConflictError("Delivery already committed.");
      }
    },
    async stage(session, model, action, rows, entries, previousStatus) {
      const metadata = model.schema?.$kimepopIntegration;
      if (incoming) {
        if (
          !metadata ||
          incoming.link.targetModule !== metadata.module ||
          action !== "CREATED" ||
          rows.length !== 1
        )
          throw new AuthorizationError();
        await worker.receive(session, incoming, trace);
        accepted = true;
      }
      // Each changed row has its own deliveries, even under the same trace.
      // The opaque group never reveals the record ID or its audit key.
      const groups = [];
      for (const link of sources) {
        if (events[link.trigger] !== action) continue;
        if (link.transition) {
          if (previousStatus === undefined || rows.length !== 1)
            throw new ValidationError("Cannot confirm the source transition. Upgrade and regenerate the service.");
          if (previousStatus !== link.transition[0] || rows[0].status !== link.transition[1]) continue;
        }
        if (!metadata) throw new ValidationError("Regenerate modules to bind service integrations.");
        if (metadata.module !== link.sourceModule) continue;
        if (link.mappings.some((m) => !metadata.read.includes(m.from))) throw new AuthorizationError();
        for (let i = 0; i < rows.length; i++) {
          groups[i] ??= randomHex(16);
          const id = await worker.stage(session, link, rows[i], entries[i].auditId, trace, groups[i], entries[i].entityId);
          queued.set(id, link.protocol);
        }
      }
    },
    async finish(res, response) {
      if (replay) {
        res.set("X-Kimepop-Receipt", incoming.key);
        res.status(200).json({ success: true, duplicate: true });
        return true;
      }
      if (response?.statusCode >= 200 && response.statusCode < 300) {
        if (incoming && !accepted) throw new ConflictError("Integration receipt was not committed.");
        if (incoming) res.set("X-Kimepop-Receipt", incoming.key);
        if (queued.size) {
          const [id, protocol] = queued.entries().next().value;
          const state = queued.size === 1 && protocol === "rest" ? await worker.immediate(id) : "queued";
          res.set("X-Kimepop-Delivery", state);
          worker.wake();
        }
      }
      return false;
    },
  };
}

module.exports = { mount };
