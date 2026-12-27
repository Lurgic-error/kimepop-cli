// Exercise the same compact declarations and reviewed source edits that the
// designer uses. No driver daemon or supplied application directory is used.
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const openProject = require("../gui/project");
const { testEnvironment } = require("../scripts/verify-gui.cjs");
const examples = require("./field-values.json");
const goBinary = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;

async function project(t, runtime, configure) {
  const model = await import("../gui/web/design.mjs");
  const design = { ...model.blank(), name: "catalog", runtime, database: "sqlite", nodeDatabase: "sqlite" };
  const sample = model.moduleSpec("parcel");
  await configure(design, sample, model);
  design.modules.push(sample);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-typed-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, design.name);
  const cli = runtime === "go" ? [goBinary] : [process.execPath, require.resolve("../bin/cli")];
  const env = testEnvironment(process.env, cwd);
  const run = (dir, ...args) =>
    execFileSync(cli[0], [...cli.slice(1), ...args], { cwd: dir, env, encoding: "utf8", stdio: "pipe" });
  const [heading, ...rows] = run(cwd, "field-types").trim().split("\n\n")[0].split("\n");
  assert.equal(heading, "42 field types");
  assert.deepEqual(rows.join(" ").trim().split(/\s+/).sort(), [...model.types].sort());
  for (const [i, argv] of model.commands(model.plan(design)).entries()) run(i ? root : cwd, ...argv);
  const workspace = openProject(root, cli);
  t.after(() => workspace.console.close());
  const parcel = (current) => current.modules.find((m) => m.name === "parcel");
  const read = () => parcel(workspace.read().design);
  const edit = async (change) => {
    const current = workspace.read();
    change(parcel(current.design));
    const plan = await workspace.review(current.revision, current.design);
    workspace.apply(plan.id);
    return read();
  };
  return { sample, read, edit, field: model.field, regenerate: () => run(root, "generate") };
}

const get = (parent, name) => (parent.fields || parent.properties).find((f) => f.name === name);

for (const runtime of ["node", "go"]) {
  const limits = { skip: runtime === "go" && !goBinary, timeout: 240000 };
  test(
    runtime + " existing plain object IDs remain editable and named external references can be cleared",
    limits,
    async (t) => {
      const { read, edit, field, regenerate } = await project(t, runtime, (_, m, { field }) => {
        m.fields = [
          field("externalKey", "objectId"),
          { ...field("remote", "objectId"), arg: "ExternalEntity" },
          { ...field("destinations", "object"), array: true, properties: [field("region", "country")] },
        ];
      });
      assert.equal(get(read(), "externalKey").arg, "");
      assert.equal(get(read(), "remote").arg, "ExternalEntity");
      const changed = await edit((m) => {
        get(m, "externalKey").options = { description: "Source key" };
        get(m, "remote").arg = "";
        get(m, "destinations").properties.push({ ...field("externalKeys", "objectId"), array: true });
        m.fields.push(field("newKey", "objectId"));
      });
      const check = (mod) => {
        for (const name of ["externalKey", "remote", "newKey"]) {
          assert.equal(get(mod, name).type, "objectId");
          assert.equal(get(mod, name).arg, "");
        }
        assert.equal(get(mod, "externalKey").options.description, "Source key");
        assert.deepEqual(get(get(mod, "destinations"), "externalKeys"), {
          ...field("externalKeys", "objectId"),
          array: true,
        });
      };
      check(changed);
      regenerate();
      check(read());
    },
  );

  test(
    runtime + " CLI and GUI preserve the complete typed catalog, nested arrays, defaults and bounds",
    limits,
    async (t) => {
      const { typedDefaults, generatedDefaults } = await import("../gui/web/field-options.mjs");
      const defaults = Object.fromEntries(examples.map(([name, value]) => [name.split("(")[0], value]));
      Object.assign(defaults, {
        quantity: { value: "2.45", unit: "kg" },
        integer: 0,
        number: 0,
        boolean: false,
        enum: "local",
        string: "Alpha",
        text: "Details",
      });
      const { read, edit, sample, regenerate } = await project(t, runtime, (d, m, model) => {
        const { moduleSpec, field, available, scalarOnly, exact } = model;
        for (const name of ["category", "supplier"])
          d.modules.push({ ...moduleSpec(name), fields: [field("name", "string", true)] });
        const top = available(d, 0),
          nested = available(d, 1);
        assert.equal(top.length, 42);
        assert.equal(nested.length, 34);
        const make = (type, prefix, array = false) => {
          const f = { ...field(prefix + type[0].toUpperCase() + type.slice(1), type), array };
          const options = { description: "Example " + type };
          if (type === "enum") f.arg = "local,remote";
          if (type === "ref") {
            f.arg = "category";
            // Use both non-default policies. Node omits the default delete
            // policy from the compact spec and reconstitutes it on load.
            Object.assign(options, { onArchive: "restrict", onDelete: "allow" });
          }
          if (type === "polymorphicRef") f.arg = "category,supplier";
          if (type === "sequence")
            Object.assign(options, { format: "A-{fiscalYear}-{number}", width: 6, fiscalMonth: 7, start: 3 });
          if (type === "object") f.properties = [field("name", "string", true)];
          if (type === "integer" || type === "number") Object.assign(options, { min: 0, max: 42 });
          if (type === "string") Object.assign(options, { minLength: 1, maxLength: 50, pattern: "^[A-Za-z]+$" });
          if (exact.includes(type)) {
            f.arg = "12,2";
            Object.assign(options, { minExact: "0.00", maxExact: type === "percentage" ? "100.00" : "999.99" });
          }
          if (
            prefix === "sample" &&
            (typedDefaults.includes(type) ||
              ["integer", "number", "enum", "boolean", "string", "text"].includes(type))
          )
            options.default = defaults[type];
          return { ...f, options };
        };
        m.fields = top.map((type) => make(type, "sample"));
        get(m, "sampleObject").properties = nested.map((type) => make(type, "nested"));
        m.fields.push({
          ...field("lines", "object"),
          array: true,
          properties: nested.map((type) => make(type, "inner", true)),
        });
        m.fields.push(...top.filter((type) => !scalarOnly.includes(type)).map((type) => make(type, "many", true)));
        for (const [type, dynamicDefault] of Object.entries(generatedDefaults))
          m.fields.push({ ...field("fresh" + type, type), options: { dynamicDefault } });
      });
      const check = (expected, actual, prefix = "") => {
        assert.equal(actual.length, expected.length, prefix + "field count");
        for (const spec of expected) {
          const item = actual.find((row) => row.name === spec.name);
          const name = prefix + spec.name;
          assert.ok(item, name);
          for (const key of ["name", "type", "arg", "array", "required", "options"])
            assert.deepEqual(item[key], spec[key], name + "." + key);
          if (spec.properties) check(spec.properties, item.properties, name + ".");
        }
      };
      check(sample.fields, read().fields);
      const amend = (m) => {
        get(get(m, "sampleObject"), "nestedString").options.minLength = 2;
        get(get(m, "lines"), "innerMoney").options.minExact = "1.00";
        get(m, "sampleCountry").options.default = "KE";
        get(m, "sampleBoolean").options.default = true;
      };
      const after = await edit(amend);
      amend(sample);
      check(sample.fields, after.fields);
      regenerate();
      check(sample.fields, read().fields);
      t.diagnostic(
        "42 scalar choices, 35 top-level lists, 34 nested types, 34 inner lists and four generated defaults.",
      );
    },
  );
}
