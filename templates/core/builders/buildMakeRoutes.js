const express = require("express");
const { normalizeEntityName } = require("../utils/inflection");
const { actionRoutePath, orderActionsForRouting } = require("../utils/actionRoutes");
const { logger } = require("../logging/logger");

/**
 * Convention:
 * controllers keys look like:
 *  - listInvoices
 *  - findInvoice
 *  - createInvoice / createInvoices
 *  - updateInvoice / updateInvoices
 *  - archiveInvoice / archiveInvoices
 *  - restoreInvoice / restoreInvoices
 *  - changeInvoiceStatus
 *  - deleteInvoice / deleteInvoices
 *
 * Routes follow CLAUDE.md §11.1 RESTful conventions.
 * Order matters: bulk variants register first within each method
 * group so a literal /bulk path matches before /:idField.
 *
 * Matching is by exact key name only — see `keyFor` below.
 */
const ROUTE_CONFIG = [
  /* GET — list, find */
  { prefix: "list",    method: "get",    path: () => "/",                                 bulk: false },
  { prefix: "find",    method: "get",    path: ({ idField }) => `/:${idField}`,           bulk: false },

  /* POST — create */
  { prefix: "create",  method: "post",   path: () => "/bulk",                             bulk: true  },
  { prefix: "create",  method: "post",   path: () => "/",                                 bulk: false },

  /* PATCH — update */
  { prefix: "update",  method: "patch",  path: () => "/bulk",                             bulk: true  },
  { prefix: "update",  method: "patch",  path: ({ idField }) => `/:${idField}`,           bulk: false },

  /* PATCH — archive */
  { prefix: "archive", method: "patch",  path: () => "/bulk/archive",                     bulk: true  },
  { prefix: "archive", method: "patch",  path: ({ idField }) => `/:${idField}/archive`,   bulk: false },

  /* PATCH — restore */
  { prefix: "restore", method: "patch",  path: () => "/bulk/restore",                     bulk: true  },
  { prefix: "restore", method: "patch",  path: ({ idField }) => `/:${idField}/restore`,   bulk: false },

  /* PATCH — status (its own permission; managed statuses refused by the validator) */
  { prefix: "changeStatus", method: "patch", path: ({ idField }) => `/:${idField}/status`, bulk: false },

  /* DELETE — restricted use; CLAUDE.md §15.5 */
  { prefix: "delete",  method: "delete", path: () => "/bulk",                             bulk: true  },
  { prefix: "delete",  method: "delete", path: ({ idField }) => `/:${idField}`,           bulk: false },
];

const PREFIX_TO_ACTION = {
  list:    "read",
  find:    "read",
  create:  "create",
  update:  "update",
  archive: "archive",
  restore: "restore",
  changeStatus: "changeStatus",
  delete:  "delete",
};

/* ---------- helpers ---------- */

function capitalize(s = "") {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * The controller key each rule answers to. Exact names only: a prefix match
 * routed a hand-written `updateAppointmentStatus` as the generic update, and
 * agents had to name controllers defensively to avoid it.
 */
function keyFor(rule, { singular, plural }) {
  if (rule.prefix === "list") return `list${plural}`;
  if (rule.prefix === "changeStatus") return `change${singular}Status`;
  return `${rule.prefix}${rule.bulk ? plural : singular}`;
}

/**
 * Singular and plural for keyFor.
 *
 * The singular comes from entityName when given, else from the keys present.
 * The plural comes from entityPlural when given — the routes template passes
 * both, since inflection cannot recover a plural the spec overrode
 * (normalizeEntityName("Person") answers "People" for a module declared with
 * --plural Personnel).
 *
 * Without entityPlural (a route file written by kimepop 3.0.0 that
 * routes-entity-name could not patch) a `list<X>` key may supply it, but only
 * when X is evidently this entity's plural: X inflects back to the singular,
 * or a bulk key (create<X>, update<X>, ...) exists too. A hand-written
 * `listOverdueInvoices` is neither, so it can never take over GET / or make
 * the bulk routes disappear.
 */
function namesFor(controllers, entityName, entityPlural) {
  const keys = Object.keys(controllers);
  const listPlurals = keys.filter((k) => /^list[A-Z]/.test(k)).map((k) => k.slice("list".length));

  const isPluralOf = (suffix, singular) => {
    if (normalizeEntityName(suffix).singular === singular) return true;
    return ["create", "update", "archive", "restore", "delete"].some((p) => typeof controllers[`${p}${suffix}`] === "function");
  };

  const withPlural = (names) => {
    if (entityPlural) return { ...names, plural: entityPlural };
    if (listPlurals.includes(names.plural)) return names;
    const plural = listPlurals.find((suffix) => isPluralOf(suffix, names.singular));
    return plural ? { ...names, plural } : names;
  };

  if (entityName) return withPlural(normalizeEntityName(entityName));

  const find = keys.find((k) => /^find[A-Z]/.test(k));
  if (find) return withPlural(normalizeEntityName(find.slice("find".length)));

  // No find key (an actions list without find): change<Singular>Status still
  // names the singular unambiguously — unlike create/update/archive/restore/
  // delete it never has a bulk form, so its suffix cannot be the plural.
  const changeStatus = keys.find((k) => /^change[A-Z].*Status$/.test(k));
  if (changeStatus) {
    return withPlural(normalizeEntityName(changeStatus.slice("change".length, -"Status".length)));
  }

  if (entityPlural) return { ...normalizeEntityName(entityPlural), plural: entityPlural };
  if (listPlurals.length) {
    const plural = listPlurals[0];
    return { ...normalizeEntityName(plural), plural };
  }

  const first = keys.find((k) => /^(create|update|archive|restore|delete)[A-Z]/.test(k));
  const suffix = first ? first.replace(/^(create|update|archive|restore|delete)/, "") : "";
  return normalizeEntityName(suffix || "Entity");
}

/* ---------- builder ---------- */

module.exports = function buildMakeRoutes({
  controllers,
  makeControllerCallback,
  idField = "id",
  middleware = {},
  policies = null,
  authorize = null,
  authenticate = null,
  entityName = null,
  entityPlural = null,
  actions = [],
}) {
  if (!controllers) {
    throw new Error("buildMakeRoutes requires controllers");
  }
  if (!makeControllerCallback) {
    throw new Error("buildMakeRoutes requires makeControllerCallback");
  }

  const router = express.Router();
  const names = namesFor(controllers, entityName, entityPlural);
  const guarded = typeof authorize === "function";
  const native = actions.native && require("../db/expand").bind({
    native: actions.native, names, idField, controllers, authenticate, authorize,
    permissions: policies?.permissions, middleware, makeControllerCallback,
  });
  // Bind the operation while composing routes. Query strings, record fields
  // and client headers cannot choose which contextual rule is evaluated.
  const operation = action => guarded ? Object.freeze({ entity: names.singular, idField,
    action: ["list","lookup"].includes(action) ? "find" : action }) : null;
  const limits = require("../db/requestLimits").requestLimits(process.env);

  // Only generated, permission-bearing capabilities can register document
  // endpoints. Mount the literal /export path before the ordinary Find route.
  if (actions.documents)
    require("../db/documentRoutes").install({
      documents:actions.documents, router, names, idField, permissions:policies?.permissions,
      controllers, authenticate, authorize, operation, makeControllerCallback, limits, middleware,
    });

  // Custom actions (spec customActions) register before the CRUD routes so a
  // one-segment path such as /eligible is never taken as an identifier.
  // Query and collection actions go first, then record actions; the order
  // given is kept within each group.
  for (const action of orderActionsForRouting(actions)) {
    const controller = controllers[action.key];
    if (typeof controller !== "function") continue;

    // Fail closed, exactly as for the CRUD routes below.
    if (guarded && !action.permission) {
      logger.debug(
        { controller: action.key, action: action.name },
        `buildMakeRoutes: ${action.key} not routed — no permission is declared for action "${action.name}"`
      );
      continue;
    }

    const path = actionRoutePath(action, `:${idField}`);
    const mws = Array.isArray(middleware[action.name]) ? middleware[action.name] : [];

    // §11.2 — authenticate, authorize, route middleware, controller.
    const stack = [];
    if (typeof authenticate === "function") stack.push(authenticate);
    if (guarded) stack.push(authorize(action.permission));
    stack.push(...limits(action.method, path), ...mws, makeControllerCallback(controller, null, null, null, operation(action.name)));

    router[action.method](path, ...stack);
  }

  // Iterate ROUTE_CONFIG (already bulk-first ordered) so routes
  // register in the correct order: literal /bulk paths before the
  // /:idField param paths within the same method group.
  for (const rule of ROUTE_CONFIG) {
    const key = keyFor(rule, names);
    const controller = controllers[key];
    if (typeof controller !== "function") continue;

    // Fail closed: when routes are authorized, a controller whose action the
    // module declares no permission for is not routed at all. Otherwise a
    // hand-written key that happens to match a rule (changeAppointmentStatus
    // in a spec without changeStatus, findInvoice in a create-only module)
    // would be served with authentication and no authorization. Such
    // controllers are routed by hand, with their own authorize().
    const action = PREFIX_TO_ACTION[rule.prefix];
    const permission = policies?.permissions?.[action];
    if (guarded && !permission) {
      logger.debug(
        { controller: key, action },
        `buildMakeRoutes: ${key} not routed — no "${action}" permission is declared; route it by hand`
      );
      continue;
    }

    const path = rule.path({ idField });
    const mwKey = rule.bulk ? `bulk${capitalize(rule.prefix)}` : rule.prefix;
    const mws = Array.isArray(middleware[mwKey]) ? middleware[mwKey] : [];

    // §11.2 — authenticate, then authorize, then route middleware
    // (uploads, extra validation), then the controller.
    const stack = [];

    if (typeof authenticate === "function") {
      stack.push(authenticate);
    }

    if (guarded) stack.push(authorize(permission));

    const fieldRead = guarded && ["list", "find"].includes(rule.prefix)
      ? { entity: names.singular, list: rule.prefix === "list", ...(native ? { native } : {}) } : null;
    const retry = !rule.bulk && ["create", "update"].includes(rule.prefix) ? {
      idField, action: rule.prefix === "create" ? "CREATED" : "UPDATED",
      find: controllers["find" + names.singular],
      permission: policies?.permissions?.read, write: permission,
      // No bypass of custom Find middleware or nonstandard authorizers.
      authorized: guarded && authorize === require("../utils/authorize").authorize &&
        typeof authenticate === "function" && !middleware.find?.length,
    } : null;
    const callback = rule.bulk && rule.prefix !== "create"
      ? makeControllerCallback(controller, null, { idField, action: rule.prefix }, null, operation(rule.prefix))
      : makeControllerCallback(controller, fieldRead, null, retry, operation(rule.prefix));
    stack.push(...limits(rule.method, path), ...mws, callback);

    router[rule.method](path, ...stack);

    // The local console can inspect event metadata for a readable record.
    // Reuse the record's own controller and middleware to enforce row scope.
    // Never forward stored snapshots, reasons, identity or network details.
    if (process.env.KIMEPOP_CONSOLE_AUDIT === "1" &&
        rule.prefix === "find" && guarded && typeof authenticate === "function" &&
        entityName && !["User", "Role", "Session"].includes(entityName)) {
      const files = require("../db/managedFiles");
      if (files.enabled(permission, entityName)) {
        const context = { controller, permission, entityName, idField };
        const read = [authenticate, authorize(permission), authorize("console:listFiles")];
        router.get(path + "/files", ...read, ...limits("get", path + "/files"), ...mws, makeControllerCallback(files.route(context, false), null, null, null, operation("find")));
        router.get(path + "/files/:attachmentKey", ...read, authorize("console:downloadFile"),
          ...limits("get", path + "/files/:attachmentKey"),
          ...mws, makeControllerCallback(files.route(context, true), null, null, null, operation("find")));
      }
      const history = makeControllerCallback(async request => {
        const current = await controller(request);
        if (current.statusCode !== 200) return current;
        const entityId = request.params[idField];
        if (!entityId || current.body?.data?.[idField] !== entityId) {
          return { statusCode: 404, body: { success: false } };
        }
        const { auditRepository } = require("../audit/auditRepository");
        const workflowEvent = request.query.workflowEvent;
        if (workflowEvent !== undefined && (typeof workflowEvent !== "string" ||
            !/^[a-z][a-z0-9_]{0,30}\.[a-z][a-z0-9_]{0,30}$/.test(workflowEvent) ||
            /^(auth|audit|iam|admin|system|workflow|tenant|service|session|console)\./.test(workflowEvent)))
          return { statusCode: 400, body: { success: false, message: "Invalid workflow event." } };
        const { data, meta } = await auditRepository.findAll({
          filter: { entityId, entityType: entityName, ...(workflowEvent && { workflowEvent }) },
          page: request.query.page, limit: 100,
        });
        const events = data.map(({ auditId, action, occurredAt, correlationId, workflowEvent, workflowReceipt }) =>
          ({ auditId, action, occurredAt, correlationId,
            ...(workflowEvent && workflowReceipt && { workflowEvent, workflowReceipt }) }));
        return { statusCode: 200, body: { success: true, data: events, meta } };
      }, null, null, null, operation("find"));
      const guards = [authenticate, authorize(permission), authorize("console:audit")];
      router.get(path + "/audit", ...guards, ...limits("get", path + "/audit"), ...mws, history);
      router.get(path + "/audit/export", ...guards, authorize("console:auditExport"),
        ...limits("get", path + "/audit/export"), ...mws, history);
    }
  }

  return router;
};
module.exports.supportsRequestReplay = true;
module.exports.supportsContextPolicy = true;
module.exports.supportsDocumentRoutes = true;
