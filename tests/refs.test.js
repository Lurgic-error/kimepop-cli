const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeSpec, parseFieldsFlag } = require("../utils/spec");

const spec = (fields, extra = {}) => normalizeSpec({ name: "task", fields, ...extra });

test("ref shorthand and object form normalise with defaults", () => {
  const s = spec({ project: "ref(project)!", team: "ref(user)[]", milestone: { type: "ref", to: "project/milestone", within: "project" } });
  const project = s.fields.find((f) => f.name === "project");
  assert.deepEqual(
    { type: project.type, to: project.to, required: project.required, array: project.array, mode: project.mode, onDelete: project.onDelete, onArchive: project.onArchive, check: project.check },
    { type: "ref", to: "project", required: true, array: false, mode: null, onDelete: "restrict", onArchive: "allow", check: true }
  );
  assert.equal(s.fields.find((f) => f.name === "team").array, true);
  assert.deepEqual(s.refFields.map((r) => r.name), ["project", "team", "milestone"]);
  assert.deepEqual(parseFieldsFlag("client:ref(client)!"), { client: { type: "ref", to: "client", required: true } });
});

test("copy fields become internal persisted fields", () => {
  const s = spec({ client: { type: "ref", to: "client", copy: { clientName: "name" }, mode: "sync" } });
  const copy = s.fields.find((f) => f.name === "clientName");
  assert.equal(copy.internal, true);
  assert.deepEqual(copy.copyOf, { ref: "client", source: "name" });
  assert.ok(s.persistedFields.some((f) => f.name === "clientName"));
  assert.ok(!s.settableFields.some((f) => f.name === "clientName"));
});

test("copy field types come from the target when context is given", () => {
  const s = normalizeSpec(
    { name: "invoice", fields: { client: { type: "ref", to: "client", copy: { clientTier: "tier" } } } },
    { refTargets: { client: { naming: normalizeSpec({ name: "client" }).naming, fields: normalizeSpec({ name: "client", fields: { tier: "enum(a,b)" } }).fields, statuses: null } } }
  );
  const copy = s.fields.find((f) => f.name === "clientTier");
  assert.equal(copy.type, "enum");
  assert.deepEqual(copy.values, ["a", "b"]);
});

test("display defaults and validation", () => {
  assert.deepEqual(spec({ title: "string!", note: "text" }).display, ["title"]);
  assert.deepEqual(spec({ count: "number" }).display, ["taskId"]);
  assert.deepEqual(spec({ title: "string!", code: "string" }, { display: "code" }).display, ["code"]);
  assert.throws(() => spec({ count: "number" }, { display: "count" }), /display names "count", which is not a declared string, text or email field/);
});

test("parent: true becomes a ref placeholder", () => {
  const s = spec({ project: { type: "string", required: true, parent: true } });
  const f = s.fields.find((x) => x.name === "project");
  assert.equal(f.type, "ref"); assert.equal(f.to, "__parent__"); assert.equal(f.updatable, false);
});

test("load-time refusals", () => {
  const r = (fields, re, extra) => assert.throws(() => spec(fields, extra), re);
  r({ a: { type: "ref" } }, /field "a": ref requires "to"/);
  r({ a: { type: "ref", to: "../x" } }, /field "a": to "\.\.\/x" is not a module path/);
  r({ a: { type: "ref", to: "x", within: "b" } }, /within "b" must name another single ref field/);
  r({ a: { type: "ref", to: "x", copy: { a: "name" } } }, /copy "a" collides with a declared field/);
  r({ a: { type: "ref", to: "x", copy: { n: "name" } }, b: { type: "ref", to: "y", copy: { n: "name" } } }, /copy "n" collides with another ref's copy/);
  r({ a: { type: "ref", to: "x", array: true, copy: { n: "name" }, mode: "sync" } }, /mode "sync" is not allowed on an array ref/);
  r({ a: { type: "ref", to: "x", mode: "sync" } }, /mode requires copy/);
  r({ a: { type: "ref", to: "x", status: [] } }, /status must be a non-empty array/);
  r({ a: { type: "ref", to: "x", check: false, within: "b" }, b: "ref(y)" }, /check: false cannot be combined/);
  r({ a: { type: "ref", to: "x", onDelete: "cascade" } }, /onDelete must be "restrict" or "allow"/);
  r({ a: { type: "string", to: "x" } }, /only valid on ref fields/);
});

test("parent: true on a non-string, non-ref field is refused", () => {
  assert.throws(() => spec({ project: { type: "number", parent: true } }), /field "project": parent must be a string or ref field\./);
});

test("parent field normalises with fixed ref options and stays parentField", () => {
  const s = spec({ project: { type: "string", parent: true } });
  const f = s.parentField;
  assert.equal(f.name, "project");
  assert.deepEqual(
    { required: f.required, onDelete: f.onDelete, onArchive: f.onArchive, check: f.check, refStatus: f.refStatus, within: f.within, copy: f.copy, mode: f.mode },
    { required: true, onDelete: "restrict", onArchive: "allow", check: true, refStatus: null, within: null, copy: null, mode: null }
  );
  assert.deepEqual(s.refFields.map((r) => r.to), ["__parent__"]);
});

test("non-ref fields carry null ref options", () => {
  const f = spec({ title: "string" }).fields[0];
  assert.deepEqual(
    { to: f.to, refStatus: f.refStatus, within: f.within, copy: f.copy, mode: f.mode, onDelete: f.onDelete, onArchive: f.onArchive, check: f.check, copyOf: f.copyOf },
    { to: null, refStatus: null, within: null, copy: null, mode: null, onDelete: null, onArchive: null, check: false, copyOf: null }
  );
});

test("raw status on a ref normalises to refStatus; within and copy defaults", () => {
  const s = spec({
    client: { type: "ref", to: "client", status: ["active"], copy: { clientName: "name" } },
    engagement: { type: "ref", to: "engagement", within: "client" },
  });
  const client = s.refFields.find((r) => r.name === "client");
  assert.deepEqual(client.refStatus, ["active"]);
  assert.deepEqual(client.copy, [{ local: "clientName", source: "name" }]);
  assert.equal(client.mode, "snapshot");
  assert.equal(s.refFields.find((r) => r.name === "engagement").within, "client");
  const copy = s.fields.find((f) => f.name === "clientName");
  assert.deepEqual({ type: copy.type, required: copy.required, updatable: copy.updatable, inList: copy.inList }, { type: "string", required: false, updatable: false, inList: true });
  assert.deepEqual(s.fields.map((f) => f.name), ["client", "engagement", "clientName"]);
});

test("copy locals may not be reserved or built-in names", () => {
  assert.throws(() => spec({ a: { type: "ref", to: "x", copy: { status: "name" } } }), /field "a": copy "status"/);
  assert.throws(() => spec({ a: { type: "ref", to: "x", copy: { constructor: "name" } } }), /field "a": copy "constructor"/);
  assert.throws(() => spec({ a: { type: "ref", to: "x", copy: { "1bad": "name" } } }), /field "a": copy "1bad" is not a valid field name\./);
});

test("display accepts an array and refuses copy fields", () => {
  assert.deepEqual(spec({ title: "string!", code: "string" }, { display: ["code", "title"] }).display, ["code", "title"]);
  assert.throws(
    () => spec({ a: { type: "ref", to: "x", copy: { aName: "name" } } }, { display: "aName" }),
    /display names "aName", which is not a declared string, text or email field/
  );
});

test("serializeSpec writes ref options back in raw form and round-trips", () => {
  const { serializeSpec } = require("../utils/spec");
  const s = spec(
    {
      title: "string!",
      client: { type: "ref", to: "client", required: true, status: ["active"], copy: { clientName: "name" }, mode: "sync", onArchive: "restrict" },
      engagement: { type: "ref", to: "engagement", within: "client", onDelete: "allow" },
      legacy: { type: "ref", to: "legacyTask", check: false },
      team: "ref(user)[]",
    },
    { display: "title" }
  );
  const m = {};
  new Function("module", serializeSpec(s))(m);
  assert.deepEqual(m.exports.fields.client, { type: "ref", required: true, to: "client", status: ["active"], copy: { clientName: "name" }, mode: "sync", onArchive: "restrict", example: "Example client" });
  assert.equal(m.exports.fields.clientName, undefined);
  assert.equal(m.exports.fields.legacy.check, false);
  assert.equal(m.exports.fields.engagement.onDelete, "allow");
  const again = normalizeSpec(m.exports);
  assert.deepEqual(again.refFields, s.refFields);
  assert.deepEqual(again.display, s.display);
  assert.deepEqual(again.fields, s.fields);
});

test("action input: a plain ref is allowed, stored-only options are refused", () => {
  const withInput = (input) => normalizeSpec({ name: "task", statuses: ["open", "done"], customActions: { assign: { input, event: "ASSIGNED" } } });
  assert.equal(withInput({ assignee: "ref(user)!" }).customActions[0].input[0].type, "ref");
  for (const opt of [{ copy: { n: "name" } }, { mode: "sync" }, { onDelete: "allow" }, { onArchive: "restrict" }]) {
    assert.throws(
      () => withInput({ assignee: { type: "ref", to: "user", ...opt } }),
      /input "assignee": copy, mode, onDelete and onArchive are only valid on spec fields\./
    );
  }
});

test("buildReverseIndex maps each target module to the refs pointing at it", () => {
  const { buildReverseIndex } = require("../utils/references");
  const task = normalizeSpec({ name: "task", fields: { project: "ref(project)!", watchers: "ref(user)[]" } });
  const milestone = normalizeSpec({ name: "milestone", fields: { project: { type: "string", parent: true } } });
  const index = buildReverseIndex([
    { ...task, modulePath: "task" },
    { ...milestone, modulePath: "project/milestone" },
  ]);
  assert.deepEqual(Object.keys(index).sort(), ["project", "user"]);
  assert.deepEqual(
    index.project.map(({ module, field, array, onDelete, onArchive }) => ({ module, field, array, onDelete, onArchive })),
    [
      { module: "task", field: "project", array: false, onDelete: "restrict", onArchive: "allow" },
      { module: "project/milestone", field: "project", array: false, onDelete: "restrict", onArchive: "allow" },
    ]
  );
  assert.equal(index.project[0].moduleNaming.camelSingular, "task");
  assert.equal(index.user[0].array, true);
});

test("refTargetPath substitutes a sub-module's parent", () => {
  const { refTargetPath } = require("../utils/references");
  assert.equal(refTargetPath({ to: "__parent__" }, "project/milestone"), "project");
  assert.equal(refTargetPath({ to: "client" }, "project/milestone"), "client");
});
