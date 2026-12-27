const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseFieldsFlag,
  normalizeSpec,
  serializeSpec,
  SpecError,
} = require("../utils/spec");

test("--fields shorthand parses every supported form", () => {
  const fields = parseFieldsFlag(
    "name:string!,category:enum(ICT,Furniture)!,tags:string[],office:objectId(office),value:number"
  );

  assert.deepEqual(fields.name, { type: "string", required: true });
  assert.deepEqual(fields.category, {
    type: "enum",
    required: true,
    values: ["ICT", "Furniture"],
  });
  assert.deepEqual(fields.tags, { type: "string", required: false, array: true });
  assert.equal(fields.office.ref, "office");
  assert.equal(fields.value.type, "number");
});

test("an unparseable field is reported, not silently dropped", () => {
  assert.throws(() => parseFieldsFlag("name string"), SpecError);
  assert.throws(() => parseFieldsFlag("name:wizard"), /Unknown field type/);
  assert.throws(() => parseFieldsFlag("kind:enum"), /lists no values/);
});

test("framework-owned field names are refused", () => {
  for (const reserved of ["version", "isArchived", "createdBy", "_id", "status"]) {
    assert.throws(
      () => normalizeSpec({ name: "asset", fields: { [reserved]: "string" } }),
      /provided by the framework/,
      reserved
    );
  }
});

test("permissions follow <entity>:<action>", () => {
  const spec = normalizeSpec({ name: "assetMaintenance", fields: {} });
  assert.equal(spec.permissions.read, "assetMaintenance:read");
  assert.equal(spec.permissions.archive, "assetMaintenance:archive");
});

test("an empty transitions table means unconstrained, not all-terminal", () => {
  // Reading {} as "every status is terminal" would silently lock the whole
  // lifecycle, which is how this last broke.
  const spec = normalizeSpec({
    name: "asset",
    fields: {},
    statuses: ["draft", "active"],
    transitions: {},
  });
  assert.equal(spec.transitions, null);
});

test("a transition naming an undeclared status is rejected", () => {
  assert.throws(
    () =>
      normalizeSpec({
        name: "asset",
        fields: {},
        statuses: ["draft", "active"],
        transitions: { draft: ["published"] },
      }),
    /not in statuses/
  );
});

test("initialStatus must be one of the declared statuses", () => {
  assert.throws(
    () =>
      normalizeSpec({
        name: "asset",
        fields: {},
        statuses: ["draft"],
        initialStatus: "live",
      }),
    /not listed in statuses/
  );
});

test("a serialized spec round-trips through normalisation", () => {
  const original = normalizeSpec({
    name: "asset",
    domain: "assetManagement",
    fields: parseFieldsFlag("name:string!,category:enum(ICT,Furniture)!"),
    statuses: ["draft", "active"],
  });

  const source = serializeSpec(original);
  const module = { exports: {} };
  new Function("module", "exports", source)(module, module.exports);
  const reloaded = normalizeSpec(module.exports);

  assert.equal(reloaded.naming.singular, original.naming.singular);
  assert.equal(reloaded.basePath, original.basePath);
  assert.deepEqual(
    reloaded.fields.map((f) => f.name),
    original.fields.map((f) => f.name)
  );
  // Serialisation writes an explicit table, so the reload is constrained.
  assert.ok(reloaded.transitions, "statuses should serialize with a table");
});

test("a field can be marked internal", () => {
  const spec = normalizeSpec({
    name: "user",
    fields: {
      email: { type: "email", required: true },
      passwordHash: { type: "string", required: true, internal: true },
    },
  });

  const byName = Object.fromEntries(spec.fields.map((f) => [f.name, f]));
  assert.equal(byName.email.internal, false, "fields default to not internal");
  assert.equal(byName.passwordHash.internal, true);
});

test("internal survives a serialize/normalize round trip", () => {
  const original = normalizeSpec({
    name: "user",
    fields: { passwordHash: { type: "string", internal: true } },
  });

  const module = { exports: {} };
  new Function("module", "exports", serializeSpec(original))(module, module.exports);

  assert.equal(normalizeSpec(module.exports).fields[0].internal, true);
});

test("inputOnly survives a serialize/normalize round trip", () => {
  // `internal` had this test; `inputOnly` did not — deleting serializeSpec's
  // `inputOnly` line left the suite fully green, which is exactly the class
  // of bug this whole feature exists to catch. `kimepop add-module` and
  // `kimepop doctor`'s hand-editing flows both go through serializeSpec, so
  // an inputOnly field that silently lost the flag on a round trip would
  // reappear as a persisted field with no warning.
  const original = normalizeSpec({
    name: "user",
    fields: { password: { type: "string", inputOnly: true, minLength: 12 } },
  });

  const module = { exports: {} };
  new Function("module", "exports", serializeSpec(original))(module, module.exports);

  assert.equal(normalizeSpec(module.exports).fields[0].inputOnly, true);
});

test("a field can be marked inputOnly", () => {
  const spec = normalizeSpec({
    name: "user",
    fields: {
      email: { type: "email", required: true },
      password: { type: "string", required: true, inputOnly: true, minLength: 12 },
    },
  });

  const byName = Object.fromEntries(spec.fields.map((f) => [f.name, f]));
  assert.equal(byName.email.inputOnly, false, "fields default to not inputOnly");
  assert.equal(byName.password.inputOnly, true);
});

test("internal and inputOnly are mutually exclusive", () => {
  assert.throws(
    () =>
      normalizeSpec({
        name: "user",
        fields: {
          password: { type: "string", internal: true, inputOnly: true },
        },
      }),
    /"password".*(internal|inputOnly)/
  );
});

test("inputOnly fields are settable (creatable) but not updatable or persisted", () => {
  const spec = normalizeSpec({
    name: "user",
    fields: {
      email: { type: "email", required: true },
      password: { type: "string", required: true, inputOnly: true, minLength: 12 },
    },
  });

  assert.ok(
    spec.settableFields.some((f) => f.name === "password"),
    "inputOnly fields are settable on create"
  );
  assert.ok(
    !spec.updatableFields.some((f) => f.name === "password"),
    "inputOnly fields must not be updatable — nothing persists them"
  );
  assert.ok(
    !spec.persistedFields.some((f) => f.name === "password"),
    "inputOnly fields must not be persisted"
  );
  assert.ok(
    spec.persistedFields.some((f) => f.name === "email"),
    "ordinary fields remain persisted"
  );
});

test("inputOnlyFields is derived once alongside settableFields/persistedFields/updatableFields", () => {
  const spec = normalizeSpec({
    name: "user",
    fields: {
      email: { type: "email", required: true },
      password: { type: "string", required: true, inputOnly: true, minLength: 12 },
    },
  });

  assert.deepEqual(
    spec.inputOnlyFields.map((f) => f.name),
    ["password"]
  );
});

test("a default string example is padded up to minLength", () => {
  // A short field name with a large minLength produces a fixture shorter
  // than the rule it must satisfy: "Example pin" is 11 characters, which
  // fails a minLength: 12 field for reasons unrelated to the spec under
  // test. This example feeds the derived validator and entity test
  // fixtures (generators/tests.js), so a wrong default here ships a
  // failing generated test into every project that declares a short-named
  // field with a minLength.
  const spec = normalizeSpec({
    name: "widget",
    fields: { pin: { type: "string", required: true, minLength: 12 } },
  });
  const pin = spec.fields.find((f) => f.name === "pin");
  assert.ok(
    pin.example.length >= 12,
    `expected the example to satisfy minLength, got ${JSON.stringify(pin.example)}`
  );

  // A field whose own name is already long enough is left untouched other
  // than the "Example " prefix — padding must not run unconditionally.
  const untouched = normalizeSpec({
    name: "widget",
    fields: { description: { type: "string" } },
  });
  const description = untouched.fields.find((f) => f.name === "description");
  assert.equal(description.example, "Example description");
});

const withStatuses = (extra = {}) => ({
  name: "invoice",
  fields: { number: "string" },
  statuses: ["draft", "issued", "paid", "archived"],
  ...extra,
});

test("managedStatuses defaults to an empty list", () => {
  assert.deepEqual(normalizeSpec(withStatuses()).managedStatuses, []);
});

test("managedStatuses must be a subset of statuses", () => {
  assert.throws(
    () => normalizeSpec(withStatuses({ managedStatuses: ["refunded"] })),
    /managedStatuses names "refunded", which is not in statuses/
  );
});

test("managedStatuses without statuses is refused", () => {
  assert.throws(
    () => normalizeSpec({ name: "invoice", managedStatuses: ["paid"] }),
    /managedStatuses requires statuses/
  );
});

test("an updatable:false field is settable on create but not updatable", () => {
  const spec = normalizeSpec({
    name: "invoice",
    fields: { currency: { type: "string", updatable: false }, note: "string" },
  });
  assert.ok(spec.settableFields.some((f) => f.name === "currency"));
  assert.ok(!spec.updatableFields.some((f) => f.name === "currency"));
  assert.ok(spec.persistedFields.some((f) => f.name === "currency"));
});

test("updatable:false with internal or inputOnly is refused as redundant", () => {
  for (const flag of ["internal", "inputOnly"]) {
    assert.throws(
      () =>
        normalizeSpec({
          name: "invoice",
          fields: { x: { type: "string", updatable: false, [flag]: true } },
        }),
      new RegExp(`"x" cannot combine updatable: false with ${flag}`)
    );
  }
});

test("at most one parent field", () => {
  assert.throws(
    () =>
      normalizeSpec({
        name: "milestone",
        fields: { a: { type: "string", parent: true }, b: { type: "string", parent: true } },
      }),
    /at most one field may declare parent: true/
  );
});

test("parentField is exposed and forced non-updatable", () => {
  const spec = normalizeSpec({
    name: "milestone",
    fields: { project: { type: "string", required: true, parent: true } },
  });
  assert.equal(spec.parentField.name, "project");
  assert.ok(!spec.updatableFields.some((f) => f.name === "project"));
});

test("changeStatus is a default action only when statuses exist", () => {
  assert.ok(normalizeSpec(withStatuses()).actions.includes("changeStatus"));
  assert.ok(!normalizeSpec({ name: "tag" }).actions.includes("changeStatus"));
  assert.equal(normalizeSpec(withStatuses()).permissions.changeStatus, "invoice:changeStatus");
});

test("an explicit actions list must name changeStatus to get it", () => {
  const spec = normalizeSpec(withStatuses({ actions: ["find", "list", "update"] }));
  assert.ok(!spec.actions.includes("changeStatus"));
});

test("changeStatus without statuses is refused", () => {
  assert.throws(
    () => normalizeSpec({ name: "tag", actions: ["find", "changeStatus"] }),
    /changeStatus requires statuses/
  );
});

test("a name whose singular equals its plural is refused with advice", () => {
  assert.throws(
    () => normalizeSpec({ name: "staff" }),
    /singular and plural are both Staff; pass --singular staffMember or --plural staffMembers/
  );
});

test("serializeSpec round-trips the new options", () => {
  const spec = normalizeSpec({
    name: "milestone",
    fields: {
      project: { type: "string", required: true, parent: true },
      currency: { type: "string", updatable: false },
    },
    statuses: ["planned", "done"],
    managedStatuses: ["done"],
  });
  const source = serializeSpec(spec);
  const m = { exports: {} };
  new Function("module", source)(m);
  const again = normalizeSpec(m.exports);
  assert.equal(again.parentField.name, "project");
  assert.deepEqual(again.managedStatuses, ["done"]);
  assert.equal(again.fields.find((f) => f.name === "currency").updatable, false);
});

/* ---------- final wave: a parent field cannot be updatable (T1) ---------- */

test("an explicit { parent: true, updatable: true } is refused", () => {
  const { normalizeSpec, SpecError } = require("../utils/spec");
  assert.throws(
    () => normalizeSpec({ name: "milestone", fields: { project: { type: "string", parent: true, updatable: true } } }),
    (error) => error instanceof SpecError && /Field "project": parent fields cannot be updatable/.test(error.message)
  );
  assert.equal(
    normalizeSpec({ name: "milestone", fields: { project: { type: "string", parent: true } } }).fields[0].updatable,
    false
  );
});

/* ---------- final wave: the spec header names the module path (M3) ---------- */

test("serializeSpec tells the reader to regenerate the module by its path under src/modules", () => {
  const { normalizeSpec, serializeSpec } = require("../utils/spec");
  const sub = normalizeSpec({ name: "milestone", fields: { project: { type: "string", parent: true } } });
  assert.match(serializeSpec(sub, { modulePath: "project/milestone" }), /^ \*   kimepop generate project\/milestone$/m);
  assert.match(serializeSpec(normalizeSpec({ name: "asset" }), { modulePath: "asset" }), /^ \*   kimepop generate asset$/m);
});

test("add-module and add-sub-module write the module path into the spec header", (t) => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-spec-header-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = path.join(__dirname, "..", "bin", "cli.js");
  execFileSync("node", [cli, "create-project", "demo"], { cwd: dir, stdio: "ignore" });
  const root = path.join(dir, "demo");
  execFileSync("node", [cli, "add-module", "project", "--fields", "name:string!"], { cwd: root, stdio: "ignore" });
  execFileSync("node", [cli, "add-sub-module", "project", "milestone", "--fields", "title:string!"], { cwd: root, stdio: "ignore" });
  const read = (rel) => fs.readFileSync(path.join(root, "src/modules", rel), "utf8");
  assert.match(read("project/project.spec.js"), /^ \*   kimepop generate project$/m);
  assert.match(read("project/milestone/milestone.spec.js"), /^ \*   kimepop generate project\/milestone$/m);
  // The command the header names works.
  execFileSync("node", [cli, "generate", "project/milestone"], { cwd: root, stdio: "ignore" });
});
