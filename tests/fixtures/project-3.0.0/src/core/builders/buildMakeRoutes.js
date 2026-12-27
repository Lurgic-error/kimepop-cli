const express = require("express");
const { normalizeEntityName } = require("../utils/inflection");

/**
 * Convention:
 * controllers keys look like:
 *  - listInvoices
 *  - findInvoice
 *  - createInvoice / createInvoices
 *  - updateInvoice / updateInvoices
 *  - archiveInvoice / archiveInvoices
 *  - restoreInvoice / restoreInvoices
 *  - deleteInvoice / deleteInvoices
 *
 * Routes follow CLAUDE.md §11.1 RESTful conventions.
 * Order matters: bulk variants register first within each method
 * group so a literal /bulk path matches before /:idField.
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
  delete:  "delete",
};

/* ---------- helpers ---------- */

function capitalize(s = "") {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function isBulkAction(controllerName, prefix) {
  // list and find never have bulk variants — their controller-key
  // suffix is plural for list / singular for find, but neither is
  // a multi-record action.
  if (prefix === "list" || prefix === "find") return false;

  const suffix = controllerName.slice(prefix.length);
  if (!suffix) return false;

  const { plural } = normalizeEntityName(suffix);
  return suffix === plural;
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
}) {
  if (!controllers) {
    throw new Error("buildMakeRoutes requires controllers");
  }
  if (!makeControllerCallback) {
    throw new Error("buildMakeRoutes requires makeControllerCallback");
  }

  const router = express.Router();

  // Iterate ROUTE_CONFIG (already bulk-first ordered) so routes
  // register in the correct order: literal /bulk paths before the
  // /:idField param paths within the same method group.
  for (const rule of ROUTE_CONFIG) {
    const entry = Object.entries(controllers).find(([name]) =>
      name.startsWith(rule.prefix) && isBulkAction(name, rule.prefix) === rule.bulk
    );
    if (!entry) continue;

    const [, controller] = entry;
    const path = rule.path({ idField });
    const mwKey = rule.bulk ? `bulk${capitalize(rule.prefix)}` : rule.prefix;
    const mws = Array.isArray(middleware[mwKey]) ? middleware[mwKey] : [];

    // §11.2 — authenticate, then authorize, then route middleware
    // (uploads, extra validation), then the controller.
    const stack = [];

    if (typeof authenticate === "function") {
      stack.push(authenticate);
    }

    if (typeof authorize === "function" && policies?.permissions) {
      const action = PREFIX_TO_ACTION[rule.prefix];
      const permission = policies.permissions[action];
      if (permission) {
        stack.push(authorize(permission));
      }
    }

    stack.push(...mws, makeControllerCallback(controller));

    router[rule.method](path, ...stack);
  }

  return router;
};
