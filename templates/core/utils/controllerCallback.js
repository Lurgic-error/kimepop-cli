const { makeActorSnapshot } = require("./actorSnapshot");
const { ensureCorrelation } = require("./requestCorrelation");

/**
 * Adapts a framework-agnostic controller to an Express handler.
 *
 * The request handed to controllers is an explicit whitelist — never a spread
 * of `req`. Spreading the Express request would re-introduce every property
 * auth middleware attached, including the raw user object, and would overwrite
 * the actor snapshot below (CLAUDE.md §7.2, §19.3).
 */
function makeControllerCallback(controller, fieldRead, bulk, retry, operation) {
  return async (req, res, next) => {
    // Upgraded services may still have their own request middleware.
    const correlationId = ensureCorrelation(req, res);
    const request = {
      body: req.body,
      query: req.query,
      params: req.params,
      headers: {
        "content-type": req.get("content-type"),
        referer: req.get("referer"),
        "user-agent": req.get("user-agent"),
      },
      user: makeActorSnapshot(req.user),
      permissions: Array.isArray(req.user?.permissions)
        ? [...req.user.permissions]
        : [],
      files: req.files,
      file: req.file,
      cookies: req.cookies,
      ip: req.ip,
      method: req.method,
      path: req.path,
      protocol: req.protocol,
      correlationId,
      log: req.log ?? null,
    };

    let delivery;
    try {
      const links = req.app?.locals?.serviceLinks;
      // A retired link identity keeps its reserved service:<source>:<id>
      // namespace even when no integration contract remains on disk.
      if (!links && (req.get("x-kimepop-integration") != null ||
          /^service:[^:]+:[^:]+$/.test(req.user?.userId || ""))) {
        throw new (require("../builders/errors/types").AuthorizationError)();
      }
      delivery = links?.begin(req);
      const fields = require("../db/fieldPersistence");
      const grants = Object.freeze([...request.permissions]);
      // Inbound service deliveries have their own authenticated receipt contract.
      const keyed = req.get("idempotency-key") != null && req.get("x-kimepop-integration") == null;
      const replay = keyed && retry ? require("../db/requestReplay").start(req, retry, grants) : null;
      const expiry = req.get("x-kimepop-expiry") != null || /^deadline-[a-f0-9]{64}-v\d+$/.test(req.user?.userId)
        ? require("../jobs/expiry").principal(req) : undefined;
      const fieldView = fieldRead && request.user?.userId && req.method === "GET" && !delivery
        ? fields.createFieldView(fieldRead, grants) : null;
      // Bulk use cases reuse the ordinary single-row path. Capture only
      // the requested IDs before application code can change the input.
      const reviewRequested = bulk && Object.hasOwn(request.body || {}, "queryBatch");
      if (reviewRequested && (!request.user?.userId || !operation))
        throw new (require("../builders/errors/types").AuthorizationError)();
      const reviewed = reviewRequested
        ? require("../db/queryBatch").review(request.body, bulk) : null;
      if (reviewed) request.body = reviewed.input;
      const items = bulk?.action === "update" ? request.body?.items : request.body?.ids;
      const recordBatch = bulk && Object.freeze({
        idField: bulk.idField, action: bulk.action, reviewed,
        ids: Object.freeze(Array.isArray(items) ? items.map(item => {
          const id = bulk.action === "update" ? item?.[bulk.idField] : item;
          return typeof id === "string" ? id : null;
        }) : []),
      });
      const response = await fields.principals.run(
        {
          delivery, correlationId, fieldView, recordBatch, expiry, keyed, replay,
          recordOperation: operation,
          recordAuthority: process.env.OIDC_DISCOVERY !== "true" ? undefined :
            process.env.KIMEPOP_OIDC_ASSIGNED_MODULES ? require("../iam/oidc").recordAuthority(req) : null,
          actor: request.user, permissions: request.permissions,
          workflowPrincipal: Object.freeze({
            id: request.user?.userId,
            type: req.user?.principalType,
            organizationId: req.user?.organizationId,
            tenantId: req.user?.tenantId,
            purpose: req.user?.purpose,
            liveSession: req.method === "PATCH" && !!req.user?.userId &&
              (req.body?.reviewTask !== undefined || req.body?.status !== undefined) &&
              require("../iam/sessionIssuer").liveSession(req),
            grants,
          }),
          mutation: ["PATCH","DELETE"].includes(req.method) && Object.hasOwn(req.body || {}, "version")
            ? { params: req.params, version: req.body.version, emptyFile: req.get("x-kimepop-empty-file") } : null,
        }, async () => {
          if (reviewed) return reviewed.execute(() => controller(request));
          const result = fieldRead?.native && Object.hasOwn(request.query || {}, "expand")
            ? await require("../db/expand").read(controller, request, fieldRead, req.app.locals.modules)
            : await controller(request);
          if (!replay?.finish) return result;
          // A stored write receipt can only be returned through today's
          // Find policy, even when the original write is still allowed.
          return fields.principals.run({
            ...fields.principals.getStore(),
            recordOperation: operation && Object.freeze({ ...operation, action: "find" }),
          }, () => replay.finish(result, request));
        }
      );

      if (delivery && await delivery.finish(res, response)) return;
      if (response?.headers) {
        res.set(response.headers);
        res.set("x-correlation-id", correlationId);
      }
      const attachment = response?.[require("../db/managedFiles").attachment];
      if (Buffer.isBuffer(attachment)) return res.status(200).end(attachment);

      if (response?.clearedCookie) {
        res.clearCookie(response.clearedCookie, {
          httpOnly: true,
          sameSite: "none",
          secure: true,
        });
      }

      if (response?.cookie) {
        res.cookie(response.cookie.name, response.cookie.value, {
          httpOnly: true,
          secure: true,
          sameSite: "none",
          maxAge: 24 * 60 * 60 * 1000,
        });
      }

      const body = fieldView && response.statusCode === 200 && response.body?.data
        ? { ...response.body, data: fieldView.present(response.body.data) }
        : response.body;
      return res.status(response.statusCode).json(body);
    } catch (error) {
      if (delivery && await delivery.finish(res)) return;
      // A throw here means the controller's own error handling failed.
      // Hand it to the app-level error middleware so one envelope and one
      // logger cover every failure path (§17.2).
      return next(error);
    }
  };
}

module.exports = { makeControllerCallback };
module.exports.supportsRequestReplay = true;
