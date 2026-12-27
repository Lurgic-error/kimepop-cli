const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Mock mongoose for testing templates/core modules. The Schema mock captures
// the definition object it was constructed with (rather than discarding it,
// as a bare `function Schema() {}` would) so actorSnapshot.schema.js's
// derived index behaviour is actually observable in a test.
const Module = require("node:module");
const originalRequire = Module.prototype.require;

function FakeSchema(definition, options) {
  this.obj = definition;
  this.options = options;
}

// actorSnapshot.schema.js reads its declared fields from
// "../_generated/actorSnapshot". The real templates/core/_generated file
// ships with zero declared fields, so this fixture stands in for it only
// when the caller is the schema module itself — every other caller of that
// same relative path (e.g. templates/core/utils/actorSnapshot.js) still
// sees the real, unmodified file.
const FAKE_DECLARED_ACTOR_FIELDS = {
  employeeId: { type: "String", index: true, example: "EMP-4417" },
  office: { type: "String", index: false, example: "HQ" },
};

Module.prototype.require = function (id) {
  if (id === "mongoose") {
    return { Schema: FakeSchema };
  }
  if (
    id === "../_generated/actorSnapshot" &&
    typeof this.filename === "string" &&
    this.filename.endsWith("actorSnapshot.schema.js")
  ) {
    return { DECLARED_FIELDS: FAKE_DECLARED_ACTOR_FIELDS };
  }
  return originalRequire.apply(this, arguments);
};

const buildMakeEntity = require("../templates/core/builders/buildMakeEntity");
const buildMakeHandlers = require("../templates/core/builders/buildMakeHandlers");
const {
  stripImmutable,
  normalizeSort,
  normalizePagination,
  sanitizeFilter,
  DRIVER_FIELDS,
  CREATE_ONLY_FIELDS,
} = require("../templates/core/builders/buildMakeRepository");
const { hasPermission } = require("../templates/core/utils/authorize");
const { makeActorSnapshot } = require("../templates/core/utils/actorSnapshot");
const { makeEventName } = require("../templates/core/events/eventEnvelope");
const { EventHandler } = require("../templates/core/events/event");

const ID = { createID: () => "fixed-id" };
const clock = { now: () => new Date("2026-01-01T00:00:00Z") };
const ACTOR = { userId: "u1" };

const makeAsset = buildMakeEntity({
  ID,
  clock,
  entityName: "Asset",
  statuses: ["draft", "active", "archived"],
  transitions: { draft: ["active"], active: ["archived"], archived: ["draft"] },
});

/* ---------- actor snapshot (regression: raw user leaked to controllers) ---------- */

test("makeActorSnapshot exposes exactly the declared fields", () => {
  const snapshot = makeActorSnapshot({
    id: "u1",
    name: "Grace",
    passwordHash: "SECRET",
    permissions: ["asset:read"],
    sessionToken: "tok",
  });

  // Core is domain-neutral: no employeeId, designation or office unless a
  // project declares them in kimepop.config.js.
  assert.deepEqual(Object.keys(snapshot).sort(), ["email", "fullName", "userId"]);
  assert.equal(snapshot.userId, "u1", "id is an accepted alias for userId");
  assert.equal(snapshot.fullName, "Grace", "name is an accepted alias for fullName");
  assert.equal(JSON.stringify(snapshot).includes("SECRET"), false);
  assert.equal(JSON.stringify(snapshot).includes("tok"), false);
});

test("makeActorSnapshot handles null and scalar users", () => {
  assert.equal(makeActorSnapshot(null), null);
  assert.equal(makeActorSnapshot("u9").userId, "u9");
  assert.equal(makeActorSnapshot("u9").email, null);
});

test("core declares no organisational fields", () => {
  const { ACTOR_FIELDS } = require("../templates/core/_generated/actorSnapshot");
  for (const domainField of ["employeeId", "designation", "office"]) {
    assert.equal(
      ACTOR_FIELDS.includes(domainField),
      false,
      `${domainField} is domain vocabulary and must be declared, not built in`
    );
  }
});

test("makeActorSnapshot leaves a Date-valued field unchanged", () => {
  // A Date is an object with a toString(), same shape as a Mongo ObjectId —
  // readField must stringify the ObjectId case but leave a real Date alone,
  // or a project that declares a date-typed actor field (e.g. a token
  // expiry) would get calendar text like "Mon Sep 05 2026 ..." instead of
  // the Date it was given.
  const asOfDate = new Date("2026-02-01T00:00:00Z");
  const snapshot = makeActorSnapshot({ id: "u1", email: asOfDate });
  assert.equal(snapshot.email, asOfDate, "a Date value must not be stringified");
  assert.ok(snapshot.email instanceof Date);
});

/* ---------- repository field handling (regression: _id written into $set) ---------- */

test("driver fields never reach a write", () => {
  const out = stripImmutable({
    _id: "abc",
    __v: 3,
    id: "xyz",
    assetId: "a1",
    name: "Laptop",
  });
  assert.deepEqual(out, { assetId: "a1", name: "Laptop" });
});

test("createdAt and createdBy are create-only, not driver-owned", () => {
  // They must survive a create (that is when they are set) and be stripped
  // from an update.
  assert.ok(!DRIVER_FIELDS.includes("createdBy"));
  assert.ok(CREATE_ONLY_FIELDS.includes("createdBy"));

  const created = stripImmutable({ createdBy: ACTOR, name: "L" });
  assert.deepEqual(created.createdBy, ACTOR);

  const updated = stripImmutable({ createdBy: ACTOR, name: "L" }, CREATE_ONLY_FIELDS);
  assert.equal(updated.createdBy, undefined);
});

test("pagination is capped and floored (§8.5)", () => {
  assert.deepEqual(normalizePagination({ page: "3", limit: "10" }), {
    page: 3,
    limit: 10,
    skip: 20,
  });
  assert.equal(normalizePagination({ limit: 5000 }).limit, 100);
  assert.equal(normalizePagination({ page: -4 }).page, 1);
  assert.equal(normalizePagination().limit, 25);
});

test("sort strings parse into a mongo sort object", () => {
  assert.deepEqual(normalizeSort("-createdAt name"), { createdAt: -1, name: 1 });
  assert.deepEqual(normalizeSort(""), { createdAt: -1 });
  assert.deepEqual(normalizeSort(null), { createdAt: -1 });
});

test("filters drop operator injection (§8.4)", () => {
  const filter = sanitizeFilter({
    status: "active",
    $where: "sleep(1000)",
    value: { $gte: 5, $where: "x", $function: "y" },
  });
  assert.deepEqual(filter, { status: "active", value: { $gte: 5 } });
});

/* ---------- permissions (regression: wildcard grants were ignored) ---------- */

test("permission matching honours exact, resource and global wildcards", () => {
  assert.equal(hasPermission(["asset:create"], "asset:create"), true);
  assert.equal(hasPermission(["asset:*"], "asset:read"), true);
  assert.equal(hasPermission(["*"], "anything:at:all"), true);
  assert.equal(hasPermission(["asset:*"], "invoice:read"), false);
  assert.equal(hasPermission(["invoice:read"], "asset:read"), false);
  assert.equal(hasPermission(undefined, "asset:read"), false);
});

/* ---------- entity ---------- */

test("entity discards persistence bookkeeping", () => {
  const entity = makeAsset({ _id: "abc", __v: 4, id: "zzz", name: "Laptop" });
  const props = entity.toObject();
  for (const key of ["_id", "__v", "id"]) {
    assert.equal(key in props, false, `${key} leaked into the entity`);
  }
});

test("update bumps the version and refuses to move immutable fields", () => {
  const entity = makeAsset({ name: "Laptop", createdBy: ACTOR });
  const updated = entity.update(
    { name: "Laptop 2", assetId: "hijack", createdBy: { userId: "attacker" } },
    ACTOR
  );
  assert.equal(updated.version, 2);
  assert.equal(updated.assetId, entity.assetId);
  assert.deepEqual(updated.createdBy, ACTOR);
  assert.equal(entity.name, "Laptop", "the original was mutated");
});

test("update requires an actor", () => {
  assert.throws(() => makeAsset({ name: "L" }).update({}, null), /Actor is required/);
});

test("status transitions follow the declared table (§6.4)", () => {
  const draft = makeAsset({ name: "L" });
  assert.equal(draft.changeStatus("active", ACTOR).status, "active");
  assert.throws(() => draft.changeStatus("archived", ACTOR), /Cannot change Asset status/);
  assert.throws(
    () => draft.update({ status: "archived" }, ACTOR),
    /Cannot change Asset status/,
    "update() must apply the same guard as changeStatus()"
  );
});

test("an undeclared status is rejected outright", () => {
  assert.throws(() => makeAsset({ name: "L", status: "invented" }), /Invalid Asset status/);
});

test("archive requires a reason and is not repeatable", () => {
  const entity = makeAsset({ name: "L" });
  assert.throws(() => entity.archive(ACTOR), /reason is required/i);

  const archived = entity.archive(ACTOR, "superseded");
  assert.equal(archived.isArchived, true);
  assert.equal(archived.archiveReason, "superseded");
  assert.equal(archived.version, 2);

  const reloaded = makeAsset(archived.toObject());
  assert.throws(() => reloaded.archive(ACTOR, "again"), /already archived/);
  assert.throws(() => reloaded.update({ name: "x" }, ACTOR), /archived/);
});

test("restore clears the archive fields and only works on archived records", () => {
  const archived = makeAsset({ name: "L" }).archive(ACTOR, "superseded");
  const restored = makeAsset(archived.toObject()).restore(ACTOR);

  assert.equal(restored.isArchived, false);
  assert.equal(restored.archivedAt, null);
  assert.equal(restored.archiveReason, null);
  assert.equal(restored.status, "draft");

  assert.throws(() => makeAsset({ name: "L" }).restore(ACTOR), /not archived/);
});

test("an entity without a lifecycle carries no status", () => {
  const makePlain = buildMakeEntity({ ID, clock, entityName: "Note" });
  const note = makePlain({ body: "hello" });
  assert.equal("status" in note.toObject(), false);
  assert.throws(() => note.changeStatus("x", ACTOR), /no status lifecycle/);
});

/* ---------- events and handlers ---------- */

test("event names follow <DOMAIN>_<ENTITY>_<ACTION> and never repeat the domain", () => {
  assert.equal(
    makeEventName({ domain: "assetManagement", entity: "assetMaintenance", action: "created" }),
    "ASSET_MANAGEMENT_ASSET_MAINTENANCE_CREATED"
  );
  assert.equal(makeEventName({ entity: "asset", action: "created" }), "ASSET_CREATED");
  assert.equal(
    makeEventName({ domain: "asset", entity: "asset", action: "created" }),
    "ASSET_CREATED"
  );
});

test("handlers subscribe to the module's own event names", async () => {
  // Regression: deriving names here as well as in the module left subscribers
  // listening to events nothing published, so audit records were never written.
  const eventsHandler = new EventHandler();
  const events = { CREATED: "ASSET_MANAGEMENT_ASSET_CREATED" };
  const seen = [];

  buildMakeHandlers({
    entityName: "Asset",
    eventsHandler,
    events,
    middleware: [async ({ eventName }) => seen.push(`mw:${eventName}`)],
    subscribers: { onCreated: async () => seen.push("sub:created") },
  });

  eventsHandler.publish(events.CREATED, { entity: { assetId: "a1" } });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(seen, ["mw:ASSET_MANAGEMENT_ASSET_CREATED", "sub:created"]);
});

test("middleware runs even when no subscriber is registered (§16.1)", async () => {
  const eventsHandler = new EventHandler();
  const events = { ARCHIVED: "ASSET_ARCHIVED" };
  const audited = [];

  buildMakeHandlers({
    entityName: "Asset",
    eventsHandler,
    events,
    middleware: [async ({ eventName }) => audited.push(eventName)],
  });

  eventsHandler.publish("ASSET_ARCHIVED", {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(audited, ["ASSET_ARCHIVED"]);
});

/** Replaces the core logger's error with a recorder for the test's duration. */
function stubLoggerError(t) {
  const { logger } = require("../templates/core/logging/logger");
  const original = logger.error;
  const calls = [];
  logger.error = (context, message) => calls.push([message, context?.eventName]);
  t.after(() => {
    logger.error = original;
  });
  return calls;
}

test("a failing handler never escapes into the caller (§12.4)", async (t) => {
  const failures = stubLoggerError(t);
  const eventsHandler = new EventHandler();
  buildMakeHandlers({
    entityName: "Asset",
    eventsHandler,
    events: { CREATED: "ASSET_CREATED" },
    subscribers: {
      onCreated: async () => {
        throw new Error("downstream service is down");
      },
    },
  });

  assert.doesNotThrow(() => eventsHandler.publish("ASSET_CREATED", {}));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(failures, [["Event handler failed", "ASSET_CREATED"]]);
});

test("a misspelled subscriber key is rejected instead of silently ignored", () => {
  assert.throws(
    () =>
      buildMakeHandlers({
        entityName: "Asset",
        eventsHandler: new EventHandler(),
        subscribers: { onCreate: async () => {} },
      }),
    /unknown subscriber key/
  );
});

test("base indexes reference no organisational field", () => {
  const { applyBaseIndexes } = require("../templates/core/schemas/baseFields");

  const applied = [];
  const fakeSchema = { index: (spec) => applied.push(spec) };
  applyBaseIndexes(fakeSchema, { hasStatus: true });

  const keys = applied.flatMap((spec) => Object.keys(spec));
  assert.ok(
    keys.includes("createdBy.userId"),
    "should index the one actor field every system has"
  );
  assert.equal(
    keys.some((k) => /employeeId|designation|office/.test(k)),
    false,
    "no organisational field may be indexed by default"
  );
  assert.ok(keys.includes("isArchived"));
  assert.ok(keys.includes("status"), "hasStatus should add the status index");
});

/* ---------- actor snapshot sub-schema (regression: index cost was untested) ---------- */

test("the actor snapshot sub-schema indexes only fields marked index:true", () => {
  // DECLARED_FIELDS[x].type is the mongoose type name ("String"), not the
  // config's own type string ("string") — the fixture above deliberately
  // uses the mongoose spelling to match what the real generated data module
  // produces.
  const { actorSnapshotSchema } = require("../templates/core/schemas/actorSnapshot.schema");
  const def = actorSnapshotSchema.obj;

  assert.equal(def.userId.type, String);
  assert.equal(def.userId.index, true, "the one core field every system has must stay indexed");

  assert.equal(def.employeeId.type, String);
  assert.equal(def.employeeId.index, true, "a field declared index:true must be indexed");

  assert.equal(def.office.type, String);
  assert.equal(
    "index" in def.office,
    false,
    "a field without index:true must not be indexed — an unused index costs every write"
  );
});

/* ---------- buildMakeRoutes: exact-key matching + changeStatus route ---------- */

const buildMakeRoutesExact = require("../templates/core/builders/buildMakeRoutes");

function routesOf(controllers, extra = {}) {
  const router = buildMakeRoutesExact({
    controllers,
    makeControllerCallback: () => (_req, res) => res.end(),
    idField: "invoiceId",
    ...extra,
  });
  return router.stack
    .filter((l) => l.route)
    .map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
}

const noop = async () => ({});

test("a custom controller that only prefix-matches a CRUD action is not routed", () => {
  const routes = routesOf({
    updateInvoice: noop,
    updateInvoiceStatus: noop,
    listInvoices: noop,
  });
  assert.deepEqual(routes, ["get /", "patch /:invoiceId"]);
});

test("changeStatus routes to PATCH /:id/status", () => {
  const routes = routesOf({
    updateInvoice: noop,
    changeInvoiceStatus: noop,
    findInvoice: noop,
  });
  assert.deepEqual(routes, ["get /:invoiceId", "patch /:invoiceId", "patch /:invoiceId/status"]);
});

test("changeStatus is authorized with its own permission", () => {
  const seen = [];
  buildMakeRoutesExact({
    controllers: { changeInvoiceStatus: noop },
    makeControllerCallback: () => (_q, r) => r.end(),
    idField: "invoiceId",
    policies: { permissions: { changeStatus: "invoice:changeStatus", update: "invoice:update" } },
    authorize: (p) => { seen.push(p); return (_q, _r, n) => n(); },
  });
  assert.deepEqual(seen, ["invoice:changeStatus"]);
});

test("bulk and single keys are told apart by exact name", () => {
  const routes = routesOf({ createInvoice: noop, createInvoices: noop }, { entityName: "Invoice" });
  assert.deepEqual(routes, ["post /bulk", "post /"]);
});

test("buildMakeHandlers audits STATUS_CHANGED like any lifecycle event", async () => {
  const buildMakeHandlers = require("../templates/core/builders/buildMakeHandlers");
  const subscribed = [];
  buildMakeHandlers({
    entityName: "Invoice",
    eventsHandler: { subscribe: (name) => subscribed.push(name) },
    events: { CREATED: "BILLING_INVOICE_CREATED", STATUS_CHANGED: "BILLING_INVOICE_STATUS_CHANGED" },
    middleware: [async () => {}],
  });
  assert.ok(subscribed.includes("BILLING_INVOICE_STATUS_CHANGED"));
});

/* ---------- final wave: policies deny by returning false or throwing ---------- */

test("enforcePolicy lets true and undefined through and denies false with AuthorizationError", async () => {
  const { enforcePolicy } = require("../templates/core/utils/policy");
  const { AuthorizationError } = require("../templates/core/builders/errors/types");
  await assert.doesNotReject(() => enforcePolicy(true, "no"));
  await assert.doesNotReject(() => enforcePolicy(undefined, "no"));
  await assert.rejects(
    () => enforcePolicy(false, "You may not access this invoice."),
    (error) => error instanceof AuthorizationError && error.message === "You may not access this invoice."
  );
});

test("enforcePolicy awaits an async policy and propagates what it throws", async () => {
  const { enforcePolicy } = require("../templates/core/utils/policy");
  const { AuthorizationError, BusinessRuleError } = require("../templates/core/builders/errors/types");
  await assert.rejects(() => enforcePolicy(Promise.resolve(false), "denied"), AuthorizationError);
  await assert.doesNotReject(() => enforcePolicy(Promise.resolve(true), "denied"));
  await assert.rejects(() => enforcePolicy(Promise.reject(new BusinessRuleError("nope")), "denied"), BusinessRuleError);
});

test("core/index.js exports enforcePolicy", () => {
  const src = fs.readFileSync(path.join(__dirname, "../templates/core/index.js"), "utf8");
  assert.match(src, /require\("\.\/utils\/policy"\)/);
});

/* ---------- final wave: an irregular plural keeps its list and bulk routes ---------- */

const personnelControllers = () => ({
  findPerson: noop,
  listPersonnel: noop,
  createPerson: noop,
  createPersonnel: noop,
  updatePerson: noop,
});

test("a custom plural routes all five controllers without entityName (a 3.0.0 route file)", () => {
  const routes = routesOf(personnelControllers(), { idField: "personId" });
  assert.deepEqual(routes.sort(), ["get /", "get /:personId", "patch /:personId", "post /", "post /bulk"].sort());
});

test("a custom plural routes all five controllers with entityName given as the singular", () => {
  const routes = routesOf(personnelControllers(), { idField: "personId", entityName: "Person" });
  assert.deepEqual(routes.sort(), ["get /", "get /:personId", "patch /:personId", "post /", "post /bulk"].sort());
});

/* ---------- final wave: an archived record's status cannot change (T4-1) ---------- */

test("changeStatus refuses an archived record with BusinessRuleError", () => {
  const { BusinessRuleError } = require("../templates/core/builders/errors/types");
  const archived = makeAsset({ name: "Laptop", status: "active", isArchived: true });
  assert.throws(
    () => archived.changeStatus("archived", ACTOR),
    (error) => error instanceof BusinessRuleError && error.message === "Asset is archived; restore it first."
  );
});

/* ---------- re-review: fail closed on undeclared actions; explicit plural ---------- */

const allowAll = () => (_q, _r, n) => n();

test("with authorize given, a controller whose action has no permission is not routed", () => {
  const routes = routesOf(
    { findAppointment: noop, changeAppointmentStatus: noop },
    { idField: "appointmentId", entityName: "Appointment", authorize: allowAll, policies: { permissions: { read: "appointment:read" } } }
  );
  assert.deepEqual(routes, ["get /:appointmentId"]);
});

test("with authorize given, hand-written find/delete in a create-only module are not routed", () => {
  const routes = routesOf(
    { createInvoice: noop, findInvoice: noop, deleteInvoice: noop },
    { entityName: "Invoice", authorize: allowAll, policies: { permissions: { create: "invoice:create" } } }
  );
  assert.deepEqual(routes, ["post /"]);
});

test("with authorize given but no policies at all, nothing is routed", () => {
  assert.deepEqual(routesOf({ findInvoice: noop }, { entityName: "Invoice", authorize: allowAll }), []);
});

test("without authorize, routing is unchanged", () => {
  const routes = routesOf({ findAppointment: noop, changeAppointmentStatus: noop }, { idField: "appointmentId", entityName: "Appointment" });
  assert.deepEqual(routes, ["get /:appointmentId", "patch /:appointmentId/status"]);
});

test("a hand-written listOverdueInvoices does not become the plural", () => {
  const controllers = { findInvoice: noop, createInvoice: noop, createInvoices: noop, listOverdueInvoices: noop };
  const expected = ["post /bulk", "post /", "get /:invoiceId"].sort();
  assert.deepEqual(routesOf(controllers, { entityName: "Invoice" }).sort(), expected);
  assert.deepEqual(routesOf(controllers, { entityName: "Invoice", entityPlural: "Invoices" }).sort(), expected);
  assert.deepEqual(routesOf(controllers).sort(), expected);
});

test("an explicit entityPlural routes an irregular plural", () => {
  const routes = routesOf(personnelControllers(), { idField: "personId", entityName: "Person", entityPlural: "Personnel" });
  assert.deepEqual(routes.sort(), ["get /", "get /:personId", "patch /:personId", "post /", "post /bulk"].sort());
});

/* ---------- 3.2.0: custom actions ---------- */

const { applyActionSet } = require("../templates/core/utils/actionSet");

test("applyActionSet resolves now, actor, input and literals", () => {
  const now = new Date("2026-09-17T00:00:00Z");
  const out = applyActionSet(
    [
      { field: "issuedOn", source: "now", value: null },
      { field: "issuedBy", source: "actor", value: null },
      { field: "cancelReason", source: "input", value: "reason" },
      { field: "channel", source: "literal", value: "web" },
    ],
    { input: { reason: "dup" }, actor: { userId: "u1" }, clock: { now: () => now } }
  );
  assert.deepEqual(out, { issuedOn: now, issuedBy: { userId: "u1" }, cancelReason: "dup", channel: "web" });
});

test("core index exports applyActionSet", () => {
  assert.equal(typeof require("../templates/core/utils/actionSet").applyActionSet, "function");
  const src = require("fs").readFileSync(require("path").join(__dirname, "../templates/core/index.js"), "utf8");
  assert.match(src, /require\("\.\/utils\/actionSet"\)/);
});

test("action routes register before CRUD routes and are guarded", () => {
  const buildMakeRoutes = require("../templates/core/builders/buildMakeRoutes");
  const seen = [];
  const router = buildMakeRoutes({
    controllers: { findInvoice: async () => ({}), issueInvoice: async () => ({}), eligibleInvoice: async () => ({}) },
    makeControllerCallback: () => (_q, r) => r.end(),
    idField: "invoiceId",
    entityName: "Invoice", entityPlural: "Invoices",
    policies: { permissions: { read: "invoice:read", issue: "invoice:issue" } },
    authorize: (p) => { seen.push(p); return (_q, _r, n) => n(); },
    actions: [
      { key: "issueInvoice", name: "issue", target: "record", method: "patch", path: "issue", permission: "invoice:issue" },
      { key: "eligibleInvoice", name: "eligible", target: "query", method: "get", path: "eligible", permission: "invoice:read" },
    ],
  });
  const routes = router.stack.filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
  assert.deepEqual(routes, ["get /eligible", "patch /:invoiceId/issue", "get /:invoiceId"]);
  assert.deepEqual(seen, ["invoice:read", "invoice:issue", "invoice:read"]);
});

test("action route middleware is keyed by action name and runs after authorize", () => {
  const buildMakeRoutes = require("../templates/core/builders/buildMakeRoutes");
  const authz = (_q, _r, n) => n();
  const upload = (_q, _r, n) => n();
  const router = buildMakeRoutes({
    controllers: { issueInvoice: async () => ({}) },
    makeControllerCallback: () => (_q, r) => r.end(),
    idField: "invoiceId", entityName: "Invoice", entityPlural: "Invoices",
    policies: { permissions: {} },
    authorize: () => authz,
    middleware: { issue: [upload], issueInvoice: [() => { throw new Error("keyed by key"); }] },
    actions: [{ key: "issueInvoice", name: "issue", target: "record", method: "patch", path: "issue", permission: "invoice:issue" }],
  });
  const layer = router.stack.find((l) => l.route);
  const handles = layer.route.stack.map((s) => s.handle);
  assert.equal(handles.length, 3);
  assert.equal(handles[0], authz);
  assert.equal(handles[1], upload);
});

test("an action without a permission is not routed when authorize is given", () => {
  const buildMakeRoutes = require("../templates/core/builders/buildMakeRoutes");
  const router = buildMakeRoutes({
    controllers: { issueInvoice: async () => ({}) },
    makeControllerCallback: () => (_q, r) => r.end(),
    idField: "invoiceId", entityName: "Invoice", entityPlural: "Invoices",
    policies: { permissions: {} },
    authorize: () => (_q, _r, n) => n(),
    actions: [{ key: "issueInvoice", name: "issue", target: "record", method: "patch", path: "issue", permission: null }],
  });
  assert.equal(router.stack.filter((l) => l.route).length, 0);
});

test("buildMakeHandlers audits every module event once, including custom subscriptions", async () => {
  const buildMakeHandlers = require("../templates/core/builders/buildMakeHandlers");
  const { EventHandler } = require("../templates/core/events/event");
  const bus = new EventHandler();
  const audited = [];
  const handled = [];
  const result = buildMakeHandlers({
    entityName: "Invoice",
    eventsHandler: bus,
    events: { CREATED: "BILLING_INVOICE_CREATED", ISSUED: "BILLING_INVOICE_ISSUED" },
    middleware: [async ({ eventName }) => audited.push(eventName)],
    custom({ subscribe }) { subscribe("BILLING_INVOICE_ISSUED", async () => handled.push("issued")); },
  });
  bus.publish("BILLING_INVOICE_ISSUED", {});
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(audited, ["BILLING_INVOICE_ISSUED"]);
  assert.deepEqual(handled, ["issued"]);
  assert.deepEqual([...result.subscribedEvents], ["BILLING_INVOICE_CREATED", "BILLING_INVOICE_ISSUED"]);
  assert.equal(bus.listenerCount("BILLING_INVOICE_ISSUED"), 1);
});

test("buildMakeHandlers runs middleware once then every handler in order; a failing handler does not stop the rest", async (t) => {
  const failures = stubLoggerError(t);
  const buildMakeHandlers = require("../templates/core/builders/buildMakeHandlers");
  const { EventHandler } = require("../templates/core/events/event");
  const bus = new EventHandler();
  const seen = [];
  buildMakeHandlers({
    entityName: "Invoice",
    eventsHandler: bus,
    events: { CREATED: "BILLING_INVOICE_CREATED" },
    middleware: [async ({ eventName }) => seen.push(`mw:${eventName}`)],
    subscribers: {
      onCreated: [async () => seen.push("a"), async () => { throw new Error("boom"); }],
    },
    custom({ subscribe }) {
      subscribe("BILLING_INVOICE_CREATED", async () => seen.push("c"));
      subscribe("OTHER_MODULE_EVENT", async () => seen.push("other"));
    },
  });
  bus.publish("BILLING_INVOICE_CREATED", {});
  await new Promise((r) => setImmediate(r));
  bus.publish("OTHER_MODULE_EVENT", {});
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen, ["mw:BILLING_INVOICE_CREATED", "a", "c", "mw:OTHER_MODULE_EVENT", "other"]);
  assert.deepEqual(failures, [["Event handler failed", "BILLING_INVOICE_CREATED"]]);
  assert.equal(bus.listenerCount("OTHER_MODULE_EVENT"), 1);
});

test("buildMakeHandlers audits a custom-action event that nothing subscribes to", async () => {
  const buildMakeHandlers = require("../templates/core/builders/buildMakeHandlers");
  const { EventHandler } = require("../templates/core/events/event");
  const bus = new EventHandler();
  const audited = [];
  buildMakeHandlers({
    entityName: "Invoice",
    eventsHandler: bus,
    events: { CREATED: "BILLING_INVOICE_CREATED", ISSUED: "BILLING_INVOICE_ISSUED" },
    middleware: [async ({ eventName }) => audited.push(eventName)],
  });
  bus.publish("BILLING_INVOICE_ISSUED", {});
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(audited, ["BILLING_INVOICE_ISSUED"]);
});

/* ---------- 3.3.0 relations: batch lookups, copy sync, lookup builder ---------- */

function makeRecordingModel(docs = []) {
  const calls = [];
  const query = (name, args, result) => {
    const call = { name, args, session: undefined, sort: undefined, limit: undefined };
    calls.push(call);
    return {
      session(s) { call.session = s; return this; },
      sort(s) { call.sort = s; return this; },
      limit(l) { call.limit = l; return this; },
      lean() { return this; },
      exec: async () => (typeof result === "function" ? result(call) : result),
    };
  };
  return {
    calls,
    model: {
      modelName: "customer",
      find: (filter, projection) => query("find", [filter, projection], docs),
      countDocuments: (filter) => query("countDocuments", [filter], 7),
      updateMany: (filter, update, options) => query("updateMany", [filter, update, options], { modifiedCount: 3 }),
    },
  };
}

const passThroughRepositoryError = (error) => { throw error; };

function makeRelationsRepository(docs, extra = {}) {
  const buildMakeRepository = require("../templates/core/builders/buildMakeRepository");
  const fake = makeRecordingModel(docs);
  const repository = buildMakeRepository({
    model: fake.model,
    idField: "customerId",
    handleRepositoryError: passThroughRepositoryError,
    ...extra,
  });
  return { repository, calls: fake.calls };
}

test("findByIds dedupes, drops empty and non-string ids, and excludes archived by default", async () => {
  const { repository, calls } = makeRelationsRepository([{ customerId: "a" }], {
    defaultProjection: { secret: 0 },
  });
  const docs = await repository.findByIds(["a", "", "a", null, 4, " b "], { session: "S" });
  assert.deepEqual(docs, [{ customerId: "a" }]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args[0], { customerId: { $in: ["a", "b"] }, isArchived: { $ne: true } });
  assert.deepEqual(calls[0].args[1], { secret: 0 });
  assert.equal(calls[0].session, "S");

  await repository.findByIds(["a"], { includeArchived: true, projection: { name: 1 } });
  assert.deepEqual(calls[1].args[0], { customerId: { $in: ["a"] } });
  assert.deepEqual(calls[1].args[1], { name: 1 });
});

test("findByIds with no usable ids returns [] without querying", async () => {
  const { repository, calls } = makeRelationsRepository([{ customerId: "a" }]);
  assert.deepEqual(await repository.findByIds([]), []);
  assert.deepEqual(await repository.findByIds(["", null]), []);
  assert.deepEqual(await repository.findByIds(undefined), []);
  assert.equal(calls.length, 0);
});

test("countWhere sanitises the filter and applies the archive filter", async () => {
  const { repository, calls } = makeRelationsRepository();
  const n = await repository.countWhere({ clientId: "c1", $where: "1" }, { session: "S" });
  assert.equal(n, 7);
  assert.deepEqual(calls[0].args[0], { clientId: "c1", isArchived: { $ne: true } });
  assert.equal(calls[0].session, "S");
  await repository.countWhere({ clientId: "c1" }, { includeArchived: true });
  assert.deepEqual(calls[1].args[0], { clientId: "c1" });
});

test("syncCopies sends $set without $inc on non-archived records and returns the modified count", async () => {
  const { repository, calls } = makeRelationsRepository();
  const result = await repository.syncCopies({ clientId: "c1", $or: [] }, { clientName: "Acme" }, { session: "S" });
  assert.deepEqual(result, { count: 3 });
  const [filter, update, options] = calls[0].args;
  assert.deepEqual(filter, { clientId: "c1", isArchived: { $ne: true } });
  assert.deepEqual(update, { $set: { clientName: "Acme" } });
  assert.equal(update.$inc, undefined);
  assert.equal(options.session, "S");
});

test("syncCopies refuses to write lifecycle or identity fields", async () => {
  const { repository, calls } = makeRelationsRepository();
  for (const field of ["version", "customerId", "isArchived", "status", "createdBy", "createdAt"]) {
    await assert.rejects(() => repository.syncCopies({ clientId: "c1" }, { [field]: "x" }), /syncCopies/);
  }
  assert.equal(calls.length, 0);
});

test("searchPrefix escapes the query, anchors it, sorts by the field and caps the limit at 20", async () => {
  const { repository, calls } = makeRelationsRepository([{ customerId: "a" }]);
  await repository.searchPrefix("name", "a.b*", { limit: 500, session: "S" });
  const [filter] = calls[0].args;
  assert.deepEqual(filter, { name: { $regex: "^a\\.b\\*", $options: "i" }, isArchived: { $ne: true } });
  assert.ok(new RegExp(filter.name.$regex, "i").test("A.B*c"));
  assert.ok(!new RegExp(filter.name.$regex, "i").test("aXb"));
  assert.deepEqual(calls[0].sort, { name: 1 });
  assert.equal(calls[0].limit, 20);
  assert.equal(calls[0].session, "S");
  await repository.searchPrefix("name", "x", { limit: 5 });
  assert.equal(calls[1].limit, 5);
  await assert.rejects(() => repository.searchPrefix("$where", "x"), /searchPrefix/);
  await assert.rejects(() => repository.searchPrefix("a.b", "x"), /searchPrefix/);
});

test("buildMakeHandlers registers sync subscriptions on the module's dispatcher: middleware once, handle once", async () => {
  const bus = new EventHandler();
  const seen = [];
  buildMakeHandlers({
    entityName: "Invoice",
    eventsHandler: bus,
    events: { UPDATED: "BILLING_INVOICE_UPDATED" },
    middleware: [async ({ eventName }) => seen.push(`mw:${eventName}`)],
    sync: { subscriptions: [{ eventName: "BILLING_INVOICE_UPDATED", handle: async () => seen.push("sync") }] },
  });
  bus.publish("BILLING_INVOICE_UPDATED", {});
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen, ["mw:BILLING_INVOICE_UPDATED", "sync"]);
  assert.equal(bus.listenerCount("BILLING_INVOICE_UPDATED"), 1);
});

test("buildMakeHandlers does not audit a foreign target event registered only by sync", async (t) => {
  const failures = stubLoggerError(t);
  const bus = new EventHandler();
  const seen = [];
  const result = buildMakeHandlers({
    entityName: "Invoice",
    eventsHandler: bus,
    events: { CREATED: "BILLING_INVOICE_CREATED" },
    middleware: [async ({ eventName }) => seen.push(`mw:${eventName}`)],
    sync: {
      subscriptions: [
        { eventName: "CRM_CLIENT_UPDATED", handle: async (event) => seen.push(`sync:${event.n}`) },
        { eventName: "CRM_CLIENT_UPDATED", handle: async () => { throw new Error("boom"); } },
        { eventName: "CRM_CLIENT_STATUS_CHANGED", handle: async () => seen.push("status") },
      ],
    },
  });
  bus.publish("CRM_CLIENT_UPDATED", { n: 1 });
  await new Promise((r) => setImmediate(r));
  bus.publish("CRM_CLIENT_STATUS_CHANGED", {});
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen, ["sync:1", "status"]);
  assert.deepEqual(failures, [["Event handler failed", "CRM_CLIENT_UPDATED"]]);
  assert.equal(bus.listenerCount("CRM_CLIENT_UPDATED"), 1);
  assert.ok(result.subscribedEvents.includes("CRM_CLIENT_UPDATED"));
});

test("buildMakeHandlers adds a sync handle to a dispatcher custom() created, without a second listener", async () => {
  const bus = new EventHandler();
  const seen = [];
  buildMakeHandlers({
    entityName: "Invoice",
    eventsHandler: bus,
    events: { CREATED: "BILLING_INVOICE_CREATED" },
    middleware: [async ({ eventName }) => seen.push(`mw:${eventName}`)],
    custom({ subscribe }) { subscribe("CRM_CLIENT_UPDATED", async () => seen.push("custom")); },
    sync: { subscriptions: [{ eventName: "CRM_CLIENT_UPDATED", handle: async () => seen.push("sync") }] },
  });
  bus.publish("CRM_CLIENT_UPDATED", {});
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen, ["mw:CRM_CLIENT_UPDATED", "custom", "sync"]);
  assert.equal(bus.listenerCount("CRM_CLIENT_UPDATED"), 1);
});

function makeLookupHarness({ hasStatus = true, deny = [] } = {}) {
  const { AuthorizationError } = require("../templates/core/builders/errors/types");
  const { enforcePolicy } = require("../templates/core/utils/policy");
  const buildMakeLookup = require("../templates/core/builders/buildMakeLookup");
  const records = {
    c1: { customerId: "c1", firstName: "Ada", lastName: "Lovelace", status: "active", isArchived: false },
    c2: { customerId: "c2", firstName: "Alan", lastName: null, status: "archived", isArchived: true },
    c3: { customerId: "c3", firstName: "Grace", lastName: "Hopper", status: "active", isArchived: false },
  };
  const calls = [];
  const repository = {
    async findByIds(ids, opts) {
      calls.push(["findByIds", ids, opts]);
      return ids.map((id) => records[id]).filter(Boolean).reverse();
    },
    async searchPrefix(field, q, opts) {
      calls.push(["searchPrefix", field, q, opts]);
      return [records.c1, records.c2];
    },
  };
  const policy = (actor, record) => {
    if (deny.includes(record.customerId)) return false;
    if (record.customerId === "boom") throw new Error("policy crashed");
    return true;
  };
  const lookup = buildMakeLookup({
    repository,
    idField: "customerId",
    display: ["firstName", "lastName"],
    hasStatus,
    policy,
    enforcePolicy,
  });
  return { lookup, calls, AuthorizationError, records };
}

test("buildMakeLookup ids mode returns records in requested order, deduped, missing skipped, archived included", async () => {
  const { lookup, calls } = makeLookupHarness();
  const out = await lookup({ actor: { userId: "u" }, input: { ids: " c3, c1,,c3, missing, c2" } });
  assert.deepEqual(calls[0][1], ["c3", "c1", "missing", "c2"]);
  assert.equal(calls[0][2].includeArchived, true);
  assert.deepEqual(out, {
    data: [
      { id: "c3", label: "Grace Hopper", status: "active", isArchived: false },
      { id: "c1", label: "Ada Lovelace", status: "active", isArchived: false },
      { id: "c2", label: "Alan", status: "archived", isArchived: true },
    ],
  });
  const arr = await lookup({ actor: {}, input: { ids: ["c1"] } });
  assert.deepEqual(arr.data.map((d) => d.id), ["c1"]);
});

test("buildMakeLookup q mode searches the first display field and omits status when the module has none", async () => {
  const { lookup, calls } = makeLookupHarness({ hasStatus: false });
  const out = await lookup({ actor: {}, input: { q: "A" } });
  assert.equal(calls[0][0], "searchPrefix");
  assert.equal(calls[0][1], "firstName");
  assert.equal(calls[0][2], "A");
  assert.equal(calls[0][3].limit, 20);
  assert.deepEqual(out.data, [
    { id: "c1", label: "Ada Lovelace", isArchived: false },
    { id: "c2", label: "Alan", isArchived: true },
  ]);
  assert.ok(!("status" in out.data[0]));
});

test("buildMakeLookup rejects bad input with exact messages", async () => {
  const { ValidationError } = require("../templates/core/builders/errors/types");
  const { lookup } = makeLookupHarness();
  const cases = [
    [{ ids: "c1", q: "a" }, "lookup takes exactly one of ids or q."],
    [{}, "lookup takes exactly one of ids or q."],
    [{ ids: Array.from({ length: 201 }, (_, i) => `id${i}`) }, "ids must list 1 to 200 ids."],
    [{ ids: " , ," }, "ids must list 1 to 200 ids."],
    [{ q: "" }, "q must be 1 to 100 characters."],
    [{ q: "x".repeat(101) }, "q must be 1 to 100 characters."],
  ];
  for (const [input, message] of cases) {
    await assert.rejects(() => lookup({ actor: {}, input }), (error) => {
      assert.ok(error instanceof ValidationError, `${JSON.stringify(input).slice(0, 40)} -> ${error}`);
      assert.equal(error.message, message);
      return true;
    });
  }
});

test("buildMakeLookup omits records the policy denies and rethrows other policy failures", async () => {
  const { lookup } = makeLookupHarness({ deny: ["c1"] });
  const out = await lookup({ actor: {}, input: { ids: "c1,c3" } });
  assert.deepEqual(out.data.map((d) => d.id), ["c3"]);

  const buildMakeLookup = require("../templates/core/builders/buildMakeLookup");
  const { enforcePolicy } = require("../templates/core/utils/policy");
  const crashing = buildMakeLookup({
    repository: { findByIds: async () => [{ customerId: "x", firstName: "X" }] },
    idField: "customerId",
    display: ["firstName"],
    hasStatus: false,
    policy: () => { throw new Error("policy crashed"); },
    enforcePolicy,
  });
  await assert.rejects(() => crashing({ actor: {}, input: { ids: "x" } }), /policy crashed/);
});

test("core builders index exports buildMakeLookup", () => {
  const builders = require("../templates/core/builders");
  assert.equal(typeof builders.buildMakeLookup, "function");
});

test("lookup closes a candidate stream after 20 allowed rows and on policy errors", async () => {
  const buildMakeLookup = require("../templates/core/builders/buildMakeLookup");
  const { enforcePolicy } = require("../templates/core/utils/policy");
  let closed = 0;
  let visited = 0;
  const repository = {
    async searchPrefix(_field, _q, { stream }) {
      assert.equal(stream, true);
      return (async function* () {
        try {
          for (let i = 0; i < 100; i++) { visited++; yield { customerId: String(i), name: "A" }; }
        } finally { closed++; }
      })();
    },
  };
  const lookup = buildMakeLookup({ repository, idField: "customerId", display: ["name"], enforcePolicy,
    policy: (_actor, row) => Number(row.customerId) >= 30 });
  assert.equal((await lookup({ input: { q: "A" } })).data.length, 20);
  assert.equal(visited, 50);
  assert.equal(closed, 1);
  const broken = buildMakeLookup({ repository, idField: "customerId", display: ["name"], enforcePolicy,
    policy: () => { throw new Error("policy failed"); } });
  await assert.rejects(broken({ input: { q: "A" } }), /policy failed/);
  assert.equal(closed, 2);
});

test("versioned copy sync accepts the same underscore field names as a module spec", async () => {
  const { repository, calls } = makeRelationsRepository();
  await repository.syncCopies({ client_ref: "c1" }, { client_name: "Name" }, {
    source: { field: "client_ref", targetId: "c1", version: 2 },
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args[1].$set["_copyVersions.client_ref"], { targetId: "c1", version: 2 });
});
