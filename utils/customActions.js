const { SpecError } = require("./specError");
const { makeEventName } = require("../templates/core/events/eventEnvelope");
const { actionRoutePath } = require("../templates/core/utils/actionRoutes");
const { ACTION_EVENTS } = require("../generators/events");

/**
 * Custom actions — the endpoints a domain needs beyond the standard CRUD set
 * (issue, recordPayment, cancel) plus read-only queries (eligible).
 *
 * Declared under `customActions` in the module spec and normalised here, once,
 * into the shape every generator reads (design §1). Validation is load-time
 * and deliberately strict: a typo in an action should stop `generate`, not
 * produce a module that quietly does something else.
 */

// Suffixes of the events the standard actions publish. A custom action may not
// reuse one, whether or not the spec declares that standard action — a later
// edit to `actions` must not turn a valid spec into a colliding one.
const STANDARD_EVENT_SUFFIXES = Object.freeze(Object.values(ACTION_EVENTS).flat().filter(Boolean));

// Path segments the standard routes already own under a record or the
// collection — `lookup` among them since 3.3.0, where every module serves
// GET /lookup from the registry (design §2).
const RESERVED_ACTION_PATHS = Object.freeze([
  "bulk",
  "status",
  "archive",
  "restore",
  "lookup",
]);

const STANDARD_ACTION_NAMES = Object.freeze([
  "find",
  "list",
  "create",
  "update",
  "archive",
  "restore",
  "changeStatus",
  "delete",
]);

// Permission keys the standard actions use that are not themselves action
// names. An action named "read" would silently replace permissions.read.
const RESERVED_PERMISSION_KEYS = Object.freeze(["read"]);

const TARGETS = Object.freeze(["record", "collection", "query"]);

const ACTION_KEYS = Object.freeze([
  "builtin",
  "projection",
  "output",
  "target",
  "method",
  "path",
  "from",
  "to",
  "input",
  "set",
  "uses",
  "transaction",
  "event",
  "permission",
  "name",
]);

const CAMEL_CASE = /^[a-z][a-zA-Z0-9]*$/;
const KEBAB_SEGMENT = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const UPPER_SNAKE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
const MODULE_PATH = /^[a-z][a-zA-Z0-9]*(\/[a-z][a-zA-Z0-9]*)*$/;

const kebabCase = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

/** The controller/use-case keys the standard actions generate. */
function standardKeys(naming) {
  const { singular: S, plural: P } = naming;
  return [
    `find${S}`,
    `list${P}`,
    `create${S}`,
    `create${P}`,
    `update${S}`,
    `update${P}`,
    `archive${S}`,
    `archive${P}`,
    `restore${S}`,
    `restore${P}`,
    `change${S}Status`,
    `delete${S}`,
    `delete${P}`,
    // The built-in lookup query (design §2) is routed from the registry
    // exactly like a custom action, so its key is taken too.
    `lookup${P}`,
  ];
}

/**
 * The built-in `GET /lookup` query every module serves (design §2), in the
 * same shape as a custom action so the registry, the routes file, the derived
 * tests and the documentation all read one description of it. Null for a
 * module with no `read` permission — routing stays fail-closed.
 */
function lookupAction(spec) {
  const permission = spec.permissions && spec.permissions.read;
  if (!permission) return null;
  return Object.freeze({
    key: `lookup${spec.naming.plural}`,
    name: "lookup",
    target: "query",
    method: "get",
    path: "lookup",
    permission,
  });
}

function routeLabel(action) {
  const verb = action.method.toUpperCase();
  return `${verb} ${actionRoutePath(action, ":id")}`;
}

const asList = (value) => {
  if (value === undefined || value === null) return null;
  const list = Array.isArray(value) ? [...value] : [value];
  return list.length ? list : null; // empty means unset
};

function normalizeSetValue(name, field, value, inputNames) {
  const fail = () => {
    throw new SpecError(
      `customActions.${name}: set.${field}: ${JSON.stringify(value)} is not "now", "actor", "input.<field>" or a literal ({ literal: <value> }).`
    );
  };

  if (value === "now" || value === "actor") return { field, source: value, value: null };
  if (typeof value === "string") {
    const match = value.match(/^input\.([A-Za-z][A-Za-z0-9_]*)$/);
    if (!match) fail();
    if (!inputNames.includes(match[1])) {
      throw new SpecError(
        `customActions.${name}: set.${field} references input.${match[1]}, which is not declared in input.`
      );
    }
    return { field, source: "input", value: match[1] };
  }
  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
    return { field, source: "literal", value };
  }
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    Object.prototype.hasOwnProperty.call(value, "literal")
  ) {
    return { field, source: "literal", value: value.literal };
  }
  return fail();
}

function normalizeOne(name, raw, ctx) {
  const { naming, domain, statuses, transitions, fields, permissions, actions = [] } = ctx;
  const where = `customActions.${name}`;

  /* name */
  if (!CAMEL_CASE.test(name)) {
    throw new SpecError(`action name "${name}" must be camelCase (e.g. recordPayment).`);
  }
  if (STANDARD_ACTION_NAMES.includes(name)) {
    throw new SpecError(
      `"${name}" is a standard action — list it under actions, or give the custom action another name.`
    );
  }
  if (/^bulk[A-Z]/.test(name)) {
    throw new SpecError(
      `"${name}" is reserved: action names starting with "bulk" clash with the bulk routes' middleware keys.`
    );
  }
  if (RESERVED_PERMISSION_KEYS.includes(name)) {
    throw new SpecError(`"${name}" is reserved as a standard permission key; choose another action name.`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SpecError(`${where} must be an object.`);
  }
  for (const key of Object.keys(raw)) {
    if (!ACTION_KEYS.includes(key)) {
      throw new SpecError(`${where}: unknown key "${key}". Known keys: ${ACTION_KEYS.join(", ")}.`);
    }
  }

  if (raw.projection !== undefined && raw.builtin !== "records") {
    throw new SpecError(where + ": projection requires a built-in record query.");
  }
  if (raw.builtin !== undefined) {
    const records = raw.builtin === "records" && raw.target === "query" && raw.method === "GET";
    const workflow = ["workflow", "transitions"].includes(raw.builtin) && raw.target === "query" && raw.method === "GET" && statuses?.length;
    const publish = raw.builtin === "publish" && raw.target === "collection" && raw.method === "POST";
    if (!(workflow || publish || records) || typeof raw.permission !== "string" ||
        !/^[a-zA-Z][a-zA-Z0-9_.-]*(:[a-zA-Z0-9_.-]+)+$/.test(raw.permission) || raw.permission.length > 128 ||
        Object.keys(raw).some(key=>!["builtin","target","method","path","permission","event",...(records ? ["projection"] : [])].includes(key))) {
      throw new SpecError(`${where}: unsupported built-in action or options.`);
    }
    if (records) {
      try {
        const { projectionInput } = require("../gui/web/domain.mjs");
        raw = { ...raw, input: projectionInput(raw.projection,
          new Map(fields.map(f => [f.name, f])), actions, { name: naming.camelSingular }) };
      } catch (error) {
        throw new SpecError(where + ": " + error.message);
      }
    }
    if (raw.builtin === "transitions") raw = { ...raw, input: { stage: { type: "enum", required: true, values: statuses } } };
    if (publish) raw = { ...raw, input: { reason: { type: "string", required: true, maxLength: 180 } } };
  }

  /* target / method */
  const target = raw.target === undefined ? "record" : raw.target;
  if (!TARGETS.includes(target)) {
    throw new SpecError(`${where}: target must be record, collection or query (got ${JSON.stringify(raw.target)}).`);
  }
  let method;
  if (target === "query") {
    if (raw.method !== undefined && String(raw.method).toUpperCase() !== "GET") {
      throw new SpecError(`${where}: a query is always GET; remove method.`);
    }
    method = "get";
  } else if (raw.method === undefined) {
    method = target === "record" ? "patch" : "post";
  } else {
    const upper = String(raw.method).toUpperCase();
    if (upper !== "POST" && upper !== "PATCH") {
      throw new SpecError(`${where}: method must be POST or PATCH (got ${JSON.stringify(raw.method)}).`);
    }
    method = upper.toLowerCase();
  }

  /* path */
  const path = raw.path === undefined ? kebabCase(name) : raw.path;
  if (typeof path !== "string" || !KEBAB_SEGMENT.test(path)) {
    throw new SpecError(`${where}: path ${JSON.stringify(path)} must be one kebab-case segment.`);
  }
  if (RESERVED_ACTION_PATHS.includes(path)) {
    throw new SpecError(
      `${where}: path "${path}" is reserved by the standard routes (${RESERVED_ACTION_PATHS.join(", ")}).`
    );
  }

  /* from / to (and what a query may not carry) */
  if (target === "query") {
    const present = ["from", "to", "set", "transaction"].filter((k) => raw[k] !== undefined);
    if (present.length) {
      throw new SpecError(
        `${where}: from, to, set and transaction are not allowed on a query (found ${present.join(", ")}).`
      );
    }
  }
  const from = asList(raw.from);
  const to = asList(raw.to);
  if (from || to) {
    if (target === "collection") {
      throw new SpecError(`${where}: from and to are not allowed on a collection action.`);
    }
    if (!statuses) {
      throw new SpecError(`${where}: from/to require statuses.`);
    }
    for (const [key, list] of [["from", from], ["to", to]]) {
      for (const status of list || []) {
        if (!statuses.includes(status)) {
          throw new SpecError(`${where}: ${key} names "${status}", which is not in statuses.`);
        }
      }
    }
    // With the archive endpoint, "archived" belongs to it: archive and restore
    // own the archive fields, and a lookup never finds an archived record.
    if (actions.includes("archive")) {
      if ((to || []).includes("archived")) {
        throw new SpecError(`${where}: "archived" is set by the archive endpoint; an action cannot move a record to it.`);
      }
      if ((from || []).includes("archived")) {
        throw new SpecError(`${where}: archived records are excluded from lookups; "archived" cannot be a from status.`);
      }
    }
    if (transitions && from && to) {
      for (const f of from) {
        for (const t of to) {
          // Staying put (partiallyPaid -> partiallyPaid) is not a transition.
          if (f !== t && !(transitions[f] || []).includes(t)) {
            throw new SpecError(`${where}: transitions do not allow ${f} -> ${t}.`);
          }
        }
      }
    }
  }

  /* input */
  if (raw.input !== undefined && (!raw.input || typeof raw.input !== "object" || Array.isArray(raw.input))) {
    throw new SpecError(`${where}: input must be an object of fields.`);
  }
  // Lazy: utils/spec.js requires this file.
  const { normalizeField } = require("./spec");
  let output;
  if (raw.output !== undefined) {
    if (target === "record" || raw.builtin) {
      throw new SpecError(where + ": output applies only to authored queries and collection actions.");
    }
    try {
      const { responseShape, restrictedResponseFields } = require("../gui/web/domain.mjs");
      output = Object.entries(responseShape(raw.output, naming.camelSingular, restrictedResponseFields(fields)))
        .map(([key, field]) => normalizeField(key, field));
    } catch (error) {
      throw new SpecError(where + ": output: " + error.message);
    }
  }
  const input = Object.entries(raw.input || {}).map(([fieldName, field]) => {
    // Input is a request value, never stored, so nothing is copied from its
    // target and nothing restricts the target's delete or archive.
    if (field && typeof field === "object" && ["copy", "mode", "onDelete", "onArchive"].some((k) => field[k] !== undefined)) {
      throw new SpecError(
        `${where}: input "${fieldName}": copy, mode, onDelete and onArchive are only valid on spec fields.`
      );
    }
    try {
      const input = normalizeField(fieldName, field);
      if (input.classification) throw new SpecError("A restricted field needs a record write boundary.");
      if (input.visibleWhen || input.requiredWhen || input.mutableWhen)
        throw new SpecError("Field conditions apply to stored fields, not action inputs.");
      return input;
    } catch (error) {
      if (error instanceof SpecError) throw new SpecError(`${where}: input: ${error.message}`);
      throw error;
    }
  });
  const inputNames = input.map((f) => f.name);
  for (const f of input) {
    if (f.type !== "ref" || !f.within) continue;
    const partner = input.find((other) => other.name === f.within);
    if (!partner || partner === f || partner.type !== "ref" || partner.array || !partner.check) {
      throw new SpecError(
        `${where}: input "${f.name}": within "${f.within}" must name another single ref input field.`
      );
    }
  }
  // A record action's validator takes the id out of the request before it
  // builds input, so an input field with that name could never be set.
  if (target === "record" && inputNames.includes(naming.idField)) {
    throw new SpecError(
      `${where}: input field "${naming.idField}" is the record id and cannot be declared as input.`
    );
  }

  /* set */
  if (raw.set !== undefined && (!raw.set || typeof raw.set !== "object" || Array.isArray(raw.set))) {
    throw new SpecError(`${where}: set must be an object of field: value.`);
  }
  if (target === "collection" && raw.set !== undefined) {
    throw new SpecError(`${where}: set is only allowed on record actions.`);
  }
  const set = Object.entries(raw.set || {}).map(([field, value]) => {
    if (field === "status") {
      throw new SpecError(`${where}: set cannot target status — declare to instead.`);
    }
    const declared = fields.find((f) => f.name === field);
    if (!declared) {
      throw new SpecError(`${where}: set names "${field}", which is not a declared field.`);
    }
    if (declared.computed) {
      throw new SpecError(`${where}: set cannot overwrite computed field "${field}".`);
    }
    if (declared.classification || declared.visibleWhen) {
      throw new SpecError(`${where}: set cannot overwrite restricted field "${field}".`);
    }
    if (declared.inputOnly) {
      throw new SpecError(`${where}: set names "${field}", which is inputOnly and never persisted.`);
    }
    if (declared.immutable) {
      throw new SpecError(`${where}: set cannot target immutable field "${field}".`);
    }
    // A copy field is synthesised from a ref's `copy` and owned by the
    // server: `_generated/references.js` fills it from the target, and with
    // `mode: "sync"` refreshes it whenever the target changes. Letting an
    // action's `set` write one — from `input.<field>`, which is client
    // input — would persist a label the target never carried, permanently
    // under `mode: "snapshot"`.
    if (declared.copyOf) {
      throw new SpecError(
        `${where}: set names "${field}", which is copied from ${declared.copyOf.ref}.${declared.copyOf.source} — ` +
          `change that ref's copy or mode instead.`
      );
    }
    return normalizeSetValue(name, field, value, inputNames);
  });

  /* uses */
  if (raw.uses !== undefined && !Array.isArray(raw.uses)) {
    throw new SpecError(`${where}: uses must be an array of module paths.`);
  }
  const uses = [...(raw.uses || [])];
  for (const used of uses) {
    if (typeof used !== "string" || !MODULE_PATH.test(used)) {
      throw new SpecError(`${where}: uses must be an array of module paths (got ${JSON.stringify(used)}).`);
    }
    if (used === naming.camelSingular || used === ctx.rawName) {
      throw new SpecError(`${where}: uses cannot name the module itself ("${used}").`);
    }
  }
  if (new Set(uses).size !== uses.length) {
    throw new SpecError(`${where}: uses lists a module more than once.`);
  }

  if (raw.transaction !== undefined && typeof raw.transaction !== "boolean") {
    throw new SpecError(`${where}: transaction must be true or false.`);
  }
  const transaction = raw.transaction === true;

  /* event */
  let event = null;
  let eventName = null;
  if (target === "query") {
    if (raw.event !== undefined) {
      throw new SpecError(`${where}: a query publishes no event; remove event.`);
    }
  } else {
    if (raw.event === undefined || raw.event === null || raw.event === "") {
      throw new SpecError(
        `${where} needs an event — an upper-snake past-tense suffix such as "PAYMENT_RECORDED".`
      );
    }
    if (typeof raw.event !== "string" || !UPPER_SNAKE.test(raw.event)) {
      throw new SpecError(`${where}: event ${JSON.stringify(raw.event)} must be UPPER_SNAKE_CASE.`);
    }
    if (STANDARD_EVENT_SUFFIXES.includes(raw.event)) {
      throw new SpecError(`${where}: event "${raw.event}" collides with a standard event.`);
    }
    event = raw.event;
    eventName = makeEventName({ domain, entity: naming.singular, action: event });
  }

  /* permission */
  if (raw.permission !== undefined && (typeof raw.permission !== "string" || !raw.permission.trim())) {
    throw new SpecError(`${where}: permission must be a non-empty string.`);
  }
  const defaultPermission =
    target === "query"
      ? permissions.read || `${naming.camelSingular}:read`
      : `${naming.camelSingular}:${name}`;
  const permission = raw.permission === undefined ? defaultPermission : raw.permission;

  /* key */
  if (raw.name !== undefined && (typeof raw.name !== "string" || !CAMEL_CASE.test(raw.name))) {
    throw new SpecError(`${where}: name ${JSON.stringify(raw.name)} must be a camelCase identifier.`);
  }
  const key = raw.name === undefined ? `${name}${naming.singular}` : raw.name;
  if (standardKeys(naming).includes(key)) {
    throw new SpecError(`${where}: key "${key}" collides with a standard controller key.`);
  }

  return Object.freeze({
    name,
    key,
    ...(raw.builtin ? { builtin:raw.builtin } : {}),
    ...(output ? { output } : {}),
    ...(raw.projection ? { projection: raw.projection } : {}),
    target,
    method,
    path,
    from,
    to: target === "record" ? to : null,
    input,
    set,
    uses,
    transaction,
    event,
    eventName,
    permission,
    // Whether the spec named the permission; serializeSpec and the derived
    // permission test read this rather than re-deriving the default.
    permissionDeclared: raw.permission !== undefined,
  });
}

/**
 * Normalises `raw.customActions` into CustomAction[] (design §1).
 *
 * ctx: { naming, domain, statuses, transitions, fields, permissions, rawName }
 * where `permissions` is the standard permission map (a query's default
 * permission follows permissions.read).
 */
function normalizeCustomActions(rawActions, ctx) {
  if (rawActions === undefined || rawActions === null) return [];
  if (typeof rawActions !== "object" || Array.isArray(rawActions)) {
    throw new SpecError("customActions must be an object keyed by action name.");
  }

  const actions = Object.entries(rawActions).map(([name, raw]) => normalizeOne(name, raw, ctx));

  // Cross-action checks, once every action has normalised on its own.
  const seen = { route: new Map(), event: new Map(), key: new Map() };
  for (const action of actions) {
    const route = routeLabel(action);
    if (seen.route.has(route)) {
      throw new SpecError(`customActions: "${seen.route.get(route)}" and "${action.name}" both use ${route}.`);
    }
    seen.route.set(route, action.name);

    if (action.event) {
      if (seen.event.has(action.event)) {
        throw new SpecError(
          `customActions: event "${action.event}" is used by both "${seen.event.get(action.event)}" and "${action.name}".`
        );
      }
      seen.event.set(action.event, action.name);
    }

    if (seen.key.has(action.key)) {
      throw new SpecError(
        `customActions: key "${action.key}" collides — "${seen.key.get(action.key)}" and "${action.name}" both derive it.`
      );
    }
    seen.key.set(action.key, action.name);
  }

  return actions;
}

/* ---------- serialisation ---------- */

// Writes a normalised input field back in object form, keeping every
// attribute that differs from what normalizeField would default to, so the
// round trip is exact.
function serializeField(f) {
  const entry = { type: f.parent ? "string" : f.type };
  if (f.required) entry.required = true;
  if (f.array) entry.array = true;
  if (f.values) entry.values = f.values;
  if (f.ref) entry.ref = f.ref;
  require("./advancedFields").serialize(f, entry);
  // Lazy: utils/spec.js requires this file.
  require("./spec").serializeRefOptions(f, entry);
  if (f.default !== undefined) entry.default = f.default;
  if (f.index) entry.index = true;
  if (f.unique) entry.unique = true;
  if (["string", "text", "email"].includes(f.type) && !f.trim) entry.trim = false;
  if (f.lowercase) entry.lowercase = true;
  for (const k of ["min", "max", "minLength", "maxLength"]) {
    if (f[k] !== undefined) entry[k] = f[k];
  }
  if (f.pattern) entry.pattern = f.pattern;
  if (f.immutable) entry.immutable = true;
  if (f.internal) entry.internal = true;
  if (f.inputOnly) entry.inputOnly = true;
  if (f.parent) entry.parent = true;
  else if (!f.updatable) entry.updatable = false;
  if (f.description) entry.description = f.description;
  if (f.searchable) entry.searchable = true;
  if (!f.filterable && require("./spec").FILTERABLE_TYPES.includes(f.type)) {
    entry.filterable = false;
  }
  if (!f.inList) entry.inList = false;
  entry.example = f.example;
  return entry;
}

function serializeSetValue({ source, value }) {
  if (source === "now" || source === "actor") return source;
  if (source === "input") return `input.${value}`;
  return typeof value === "string" || (value && typeof value === "object") ? { literal: value } : value;
}

/** Renders spec.customActions back into the raw `customActions` object. */
function serializeCustomActions(spec) {
  const { naming } = spec;
  return Object.fromEntries(
    spec.customActions.map((a) => {
      const out = {};
      if (a.target !== "record") out.target = a.target;
      if (a.target !== "query" && a.method !== (a.target === "record" ? "patch" : "post")) {
        out.method = a.method.toUpperCase();
      }
      if (a.path !== kebabCase(a.name)) out.path = a.path;
      if (a.from) out.from = a.from;
      if (a.to) out.to = a.to.length === 1 ? a.to[0] : a.to;
      if (a.builtin) {
        out.builtin = a.builtin;
        if (a.projection) out.projection = a.projection;
        out.method = a.method.toUpperCase();
      }
      if (a.output) out.output = Object.fromEntries(a.output.map(f => [f.name, {
        type: f.type, ...(f.required ? { required: true } : {}),
      }]));
      if (!a.builtin && a.input.length) out.input = Object.fromEntries(a.input.map((f) => [f.name, serializeField(f)]));
      if (a.set.length) out.set = Object.fromEntries(a.set.map((s) => [s.field, serializeSetValue(s)]));
      if (a.uses.length) out.uses = a.uses;
      if (a.transaction) out.transaction = true;
      if (a.event) out.event = a.event;
      if (a.permissionDeclared) out.permission = a.permission;
      if (a.key !== `${a.name}${naming.singular}`) out.name = a.key;
      return [a.name, out];
    })
  );
}

module.exports = {
  normalizeCustomActions,
  serializeCustomActions,
  standardKeys,
  lookupAction,
  STANDARD_EVENT_SUFFIXES,
  RESERVED_ACTION_PATHS,
};
