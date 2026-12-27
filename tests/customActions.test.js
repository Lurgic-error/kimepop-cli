const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeSpec, serializeSpec } = require("../utils/spec");

const base = (customActions, extra = {}) => ({
  name: "invoice",
  domain: "billing",
  fields: { number: "string!", total: "number!", issuedOn: "date", cancelReason: "string" },
  statuses: ["draft", "issued", "partiallyPaid", "paid", "cancelled", "archived"],
  customActions,
  ...extra,
});

test("a record action normalises with defaults", () => {
  const [a] = normalizeSpec(base({ issue: { from: ["draft"], to: "issued", set: { issuedOn: "now" }, event: "ISSUED" } })).customActions;
  assert.deepEqual(
    { name: a.name, key: a.key, target: a.target, method: a.method, path: a.path, from: a.from, to: a.to, event: a.event, eventName: a.eventName, permission: a.permission, transaction: a.transaction, uses: a.uses },
    { name: "issue", key: "issueInvoice", target: "record", method: "patch", path: "issue", from: ["draft"], to: ["issued"], event: "ISSUED", eventName: "BILLING_INVOICE_ISSUED", permission: "invoice:issue", transaction: false, uses: [] }
  );
  assert.deepEqual(a.set, [{ field: "issuedOn", source: "now", value: null }]);
});

test("collection and query defaults", () => {
  const spec = normalizeSpec(base({
    importInvoices: { target: "collection", event: "IMPORTED" },
    eligible: { target: "query", input: { periodFrom: "date!" } },
  }));
  const c = spec.customActions.find((x) => x.name === "importInvoices");
  const q = spec.customActions.find((x) => x.name === "eligible");
  assert.equal(c.method, "post"); assert.equal(c.path, "import-invoices"); assert.equal(c.permission, "invoice:importInvoices");
  assert.equal(q.method, "get"); assert.equal(q.permission, "invoice:read"); assert.equal(q.event, null);
  assert.equal(q.input[0].name, "periodFrom"); assert.equal(q.input[0].required, true);
});

test("action permissions join spec.permissions; to statuses become managed with an owner", () => {
  const spec = normalizeSpec(base({
    issue: { from: ["draft"], to: "issued", event: "ISSUED" },
    recordPayment: { method: "POST", path: "payments", from: ["issued", "partiallyPaid"], to: ["paid", "partiallyPaid"], event: "PAYMENT_RECORDED" },
  }));
  assert.equal(spec.permissions.issue, "invoice:issue");
  assert.equal(spec.permissions.recordPayment, "invoice:recordPayment");
  assert.deepEqual([...spec.managedStatuses].sort(), ["issued", "paid", "partiallyPaid"]);
  assert.equal(spec.statusOwners.paid, "recordPayment");
});

test("set cannot write a field a ref copies — that value belongs to the target", () => {
  // The copy fields are synthesised from the ref, so they pass the "declared
  // field" test and are neither inputOnly nor immutable. Without this, a
  // `set: { clientName: "input.clientName" }` persisted client input into a
  // server-owned copy — permanently, with mode: "snapshot".
  const withRef = (customActions) => ({
    name: "invoice",
    domain: "billing",
    fields: {
      number: "string!",
      client: { type: "ref", to: "client", required: true, copy: { clientName: "name" } },
    },
    statuses: ["draft", "issued", "archived"],
    customActions,
  });

  assert.throws(
    () =>
      normalizeSpec(
        withRef({
          relabel: {
            input: { clientName: "string" },
            set: { clientName: "input.clientName" },
            event: "RELABELLED",
          },
        })
      ),
    /set names "clientName", which is copied from client\.name — change that ref's copy or mode instead\./
  );
  // A literal is refused for the same reason, not only client input.
  assert.throws(
    () => normalizeSpec(withRef({ relabel: { set: { clientName: { literal: "Acme" } }, event: "RELABELLED" } })),
    /which is copied from client\.name/
  );
  // The ref itself stays settable: moving the reference is what re-derives
  // the copy.
  assert.ok(
    normalizeSpec(withRef({ reassign: { input: { client: "ref(client)!" }, set: { client: "input.client" }, event: "REASSIGNED" } }))
  );
});

const refuses = (customActions, pattern, extra) =>
  assert.throws(() => normalizeSpec(base(customActions, extra)), pattern);

test("load-time validation", () => {
  refuses({ Issue: { event: "ISSUED" } }, /action name "Issue" must be camelCase/);
  refuses({ archive: { event: "ARCHIVED" } }, /"archive" is a standard action/);
  refuses({ issue: { path: "a/b", event: "ISSUED" } }, /path "a\/b" must be one kebab-case segment/);
  refuses({ issue: { path: "status", event: "ISSUED" } }, /path "status" is reserved/);
  refuses({ a: { path: "x", event: "A" }, b: { path: "x", event: "B" } }, /"a" and "b" both use PATCH \/:id\/x/);
  refuses({ issue: { method: "PUT", event: "ISSUED" } }, /method must be POST or PATCH/);
  refuses({ eligible: { target: "query", method: "POST" } }, /a query is always GET/);
  refuses({ issue: { from: ["nope"], event: "ISSUED" } }, /from names "nope", which is not in statuses/);
  refuses({ issue: { to: "issued", event: "ISSUED" } }, /from\/to require statuses/, { statuses: undefined });
  refuses({ issue: { from: ["draft"], to: "paid", event: "ISSUED" } }, /transitions do not allow draft -> paid/, { transitions: { draft: ["issued"], issued: ["paid"] } });
  refuses({ issue: { set: { nope: "now" }, event: "ISSUED" } }, /set names "nope", which is not a declared field/);
  refuses({ issue: { set: { issuedOn: "yesterday" }, event: "ISSUED" } }, /set\.issuedOn: "yesterday" is not "now", "actor", "input.<field>" or a literal/);
  refuses({ issue: { set: { cancelReason: "input.reason" }, event: "ISSUED" } }, /set\.cancelReason references input\.reason, which is not declared in input/);
  refuses({ issue: { set: { status: "now" }, event: "ISSUED" } }, /set cannot target status/);
  refuses({ eligible: { target: "query", from: ["draft"] } }, /from, to, set and transaction are not allowed on a query/);
  refuses({ issue: { uses: ["invoice"], event: "ISSUED" } }, /uses cannot name the module itself/);
  refuses({ issue: {} }, /issue needs an event/);
  refuses({ eligible: { target: "query", event: "X" } }, /a query publishes no event/);
  refuses({ issue: { event: "issued" } }, /event "issued" must be UPPER_SNAKE_CASE/);
  refuses({ issue: { event: "UPDATED" } }, /event "UPDATED" collides with a standard event/);
  refuses({ a: { path: "a", event: "DONE" }, b: { path: "b", event: "DONE" } }, /event "DONE" is used by both "a" and "b"/);
  refuses({ issue: { input: { status: "string" }, event: "ISSUED" } }, /provided by the framework/);
  refuses({ issue: { name: "findInvoice", event: "ISSUED" } }, /key "findInvoice" collides/);
});

test("serializeSpec round-trips customActions", () => {
  const spec = normalizeSpec(base({ issue: { from: ["draft"], to: "issued", set: { issuedOn: "now" }, event: "ISSUED" } }));
  const m = { exports: {} };
  new Function("module", serializeSpec(spec))(m);
  const again = normalizeSpec(m.exports);
  assert.deepEqual(again.customActions, spec.customActions);
});

test("set literals: numbers, booleans and null bare; strings through { literal }", () => {
  const [a] = normalizeSpec(base({
    cancel: {
      input: { reason: "string!" },
      set: { cancelReason: { literal: "n/a" }, total: 0 },
      event: "CANCELLED",
    },
  })).customActions;
  assert.deepEqual(a.set, [
    { field: "cancelReason", source: "literal", value: "n/a" },
    { field: "total", source: "literal", value: 0 },
  ]);
  const [b] = normalizeSpec(base({
    cancel: { input: { reason: "string!" }, set: { cancelReason: "input.reason", issuedOn: null }, event: "CANCELLED" },
  })).customActions;
  assert.deepEqual(b.set, [
    { field: "cancelReason", source: "input", value: "reason" },
    { field: "issuedOn", source: "literal", value: null },
  ]);
});

test("serializeSpec round-trips a full action set", () => {
  const spec = normalizeSpec(base({
    recordPayment: {
      method: "POST", path: "payments", from: ["issued", "partiallyPaid"], to: ["paid", "partiallyPaid"],
      input: { amount: { type: "number", required: true, min: 0.01 }, method: "enum(cash,bank,mobile)!", paidOn: "date" },
      event: "PAYMENT_RECORDED",
    },
    cancel: {
      from: ["draft", "issued"], to: "cancelled", input: { reason: "string!" },
      set: { cancelReason: { literal: "n/a" }, total: 0 }, uses: ["sale"], transaction: true, event: "CANCELLED",
      permission: "invoice:void", name: "voidInvoice",
    },
    importInvoices: { target: "collection", event: "IMPORTED" },
    eligible: { target: "query", input: { periodFrom: "date!" }, permission: "invoice:report" },
  }));
  const m = { exports: {} };
  new Function("module", serializeSpec(spec))(m);
  const again = normalizeSpec(m.exports);
  assert.deepEqual(again.customActions, spec.customActions);
  assert.deepEqual(again.permissions, spec.permissions);
  assert.equal(spec.permissions.eligible, "invoice:report");
});

test("a spec without customActions gains empty defaults and serialises without the key", () => {
  const spec = normalizeSpec({ name: "invoice", fields: { number: "string!" } });
  assert.deepEqual(spec.customActions, []);
  assert.deepEqual(spec.statusOwners, {});
  assert.ok(!serializeSpec(spec).includes("customActions"));
});

test("serializeSpec writes only declared managedStatuses; action-owned ones come back from the action", () => {
  const spec = normalizeSpec(base(
    { issue: { from: ["draft"], to: "issued", event: "ISSUED" } },
    { managedStatuses: ["paid"] }
  ));
  assert.deepEqual(spec.managedStatuses, ["paid", "issued"]);
  const m = { exports: {} };
  new Function("module", serializeSpec(spec))(m);
  assert.deepEqual(m.exports.managedStatuses, ["paid"]);
  assert.deepEqual(normalizeSpec(m.exports).managedStatuses, ["paid", "issued"]);
});

test("input accepts the --fields shorthand, and spec fields do too", () => {
  const spec = normalizeSpec(base({
    recordPayment: { method: "POST", path: "payments", input: { method: "enum(cash,bank,mobile)!", tags: "string[]" }, event: "PAYMENT_RECORDED" },
  }));
  const [a] = spec.customActions;
  assert.deepEqual(a.input[0].values, ["cash", "bank", "mobile"]);
  assert.equal(a.input[0].required, true);
  assert.equal(a.input[1].array, true);
  assert.equal(spec.fields.find((f) => f.name === "number").required, true);
});

test("a field or action input named like an Object.prototype member is refused", () => {
  assert.throws(
    () => normalizeSpec(base({ cancel: { from: ["draft"], to: "cancelled", input: { constructor: "string" }, event: "CANCELLED" } })),
    /constructor/
  );
  assert.throws(() => normalizeSpec({ name: "tag", fields: { toString: "string" } }), /toString/);
});

test("a record action input field named like the module's id field is refused", () => {
  assert.throws(
    () => normalizeSpec(base({ cancel: { from: ["draft"], to: "cancelled", input: { invoiceId: "string" }, event: "CANCELLED" } })),
    /customActions\.cancel: input field "invoiceId" is the record id/
  );
});

test("an action records whether its permission was declared, and serializeSpec writes only declared ones", () => {
  const spec = normalizeSpec(base({
    issue: { from: ["draft"], to: "issued", event: "ISSUED" },
    cancel: { to: "cancelled", event: "CANCELLED", permission: "invoice:cancel" },
    eligible: { target: "query" },
  }));
  const by = Object.fromEntries(spec.customActions.map((a) => [a.name, a]));
  assert.equal(by.issue.permissionDeclared, false);
  assert.equal(by.cancel.permissionDeclared, true);
  assert.equal(by.eligible.permissionDeclared, false);
  const src = serializeSpec(spec);
  const m = { exports: {} };
  new Function("module", src)(m);
  assert.equal(m.exports.customActions.cancel.permission, "invoice:cancel", "a declared permission equal to the default is kept");
  assert.ok(!("permission" in m.exports.customActions.issue));
  assert.deepEqual(normalizeSpec(m.exports).customActions, spec.customActions);
});

test("archived cannot be an action's to or from when the module has the archive endpoint", () => {
  refuses({ shelve: { to: "archived", event: "SHELVED" } }, /"archived" is set by the archive endpoint; an action cannot move a record to it/);
  refuses({ revive: { from: ["archived"], to: "draft", event: "REVIVED" } }, /archived records are excluded from lookups; "archived" cannot be a from status/);
  // Without the archive action, "archived" is an ordinary status.
  const spec = normalizeSpec(base({ shelve: { from: ["archived"], to: "archived", event: "SHELVED" } }, { actions: ["find", "list", "create", "update"] }));
  assert.deepEqual(spec.customActions[0].to, ["archived"]);
});

test("set refuses an immutable field and any collection action", () => {
  refuses(
    { issue: { set: { number: { literal: "X" } }, event: "ISSUED" } },
    /set cannot target immutable field "number"/,
    { fields: { number: { type: "string", required: true, immutable: true }, total: "number!" } }
  );
  refuses({ close: { target: "collection", set: { issuedOn: "now" }, event: "CLOSED" } }, /set is only allowed on record actions/);
});

test("a query's default permission is listed when the module has no find or list", () => {
  const spec = normalizeSpec(base({ eligible: { target: "query" } }, { actions: ["create"] }));
  assert.equal(spec.customActions[0].permission, "invoice:read");
  assert.ok(Object.values(spec.permissions).includes("invoice:read"), JSON.stringify(spec.permissions));
  // With find/list the query still shares read rather than adding a key.
  const withRead = normalizeSpec(base({ eligible: { target: "query" } }));
  assert.equal(withRead.permissions.eligible, undefined);
  assert.equal(withRead.permissions.read, "invoice:read");
});

test("action names starting with bulk are reserved", () => {
  refuses({ bulkApprove: { target: "collection", event: "BULK_APPROVED" } }, /"bulkApprove" is reserved: action names starting with "bulk"/);
  // "bulky" is not bulk<Upper>.
  assert.equal(normalizeSpec(base({ bulky: { event: "BULKED" } })).customActions[0].name, "bulky");
});

test("a field shorthand string that declares more than one field is refused", () => {
  assert.throws(
    () => normalizeSpec({ name: "invoice", fields: { number: "string!,extra:number" } }),
    /field "number" shorthand "string!,extra:number" declares more than one field/
  );
  assert.throws(
    () => normalizeSpec(base({ issue: { input: { note: "string!,other:string" }, event: "ISSUED" } })),
    /field "note" shorthand "string!,other:string" declares more than one field/
  );
  assert.deepEqual(normalizeSpec({ name: "invoice", fields: { kind: "enum(a,b)!" } }).fields[0].values, ["a", "b"]);
});

test("one derivation: every custom action route path comes from core's actionRoutePath", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { actionRoutePath, orderActionsForRouting } = require("../templates/core/utils/actionRoutes");
  assert.equal(actionRoutePath({ target: "record", path: "issue" }, ":invoiceId"), "/:invoiceId/issue");
  assert.equal(actionRoutePath({ target: "record", path: "issue" }, "{invoiceId}"), "/{invoiceId}/issue");
  assert.equal(actionRoutePath({ target: "collection", path: "close" }, ":invoiceId"), "/close");
  assert.equal(actionRoutePath({ target: "query", path: "eligible" }, "{invoiceId}"), "/eligible");
  assert.deepEqual(
    orderActionsForRouting([{ key: "a", target: "record" }, { key: "b", target: "query" }, { key: "c", target: "record" }, { key: "d", target: "collection" }]).map((a) => a.key),
    ["b", "d", "a", "c"]
  );

  const files = [
    "templates/core/builders/buildMakeRoutes.js", "utils/customActions.js", "generators/actionFiles.js",
    "generators/docs.js", "generators/swagger.js", "generators/tests.js", "commands/doctor.js", "generators/validators.js",
  ];
  for (const file of files) {
    const src = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    assert.doesNotMatch(src, /target === "record"\s*\?[^;]*\.path/, `${file} derives an action route path itself`);
  }

  const { ACTION_EVENTS } = require("../generators/events");
  const { STANDARD_EVENT_SUFFIXES } = require("../utils/customActions");
  assert.deepEqual([...STANDARD_EVENT_SUFFIXES], Object.values(ACTION_EVENTS).flat().filter(Boolean));
});
