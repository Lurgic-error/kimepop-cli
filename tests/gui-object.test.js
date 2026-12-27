const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseFieldsFlag, normalizeSpec, specFileBody } = require("../utils/spec");
const { ruleFor } = require("../generators/fieldRules");

const shorthand = "lines:object(sku:string!,tags:string[],details:object(count:integer!,size:enum(S,M))!)[]!";
test("nested arrays of closed objects round-trip through the CLI and entity rules", () => {
  const fields = parseFieldsFlag(shorthand);
  const spec = normalizeSpec({ name: "order", fields });
  const lines = spec.fields[0];
  assert.equal(lines.type, "object");
  assert.equal(lines.array, true);
  assert.deepEqual(specFileBody(spec).fields.lines.properties, fields.lines.properties);
  const validate = new Function("props", "ValidationError", ruleFor(lines, "Order"));
  const input = { sku: "A1", tags: ["a", "b"], details: { count: 2, size: "S" } };
  validate({ lines: [input] }, Error);
  for (const bad of [null, { ...input, extra: 1 }, { ...input, tags: "bad" }, { ...input, details: {} },
    { ...input, details: { count: 1.2 } }, { ...input, details: { count: 3, size: "L" } }]) {
    assert.throws(() => validate({ lines: [input, bad] }, Error));
  }
  for (const raw of ["bad:object()", "bad:object(x:ref(account))", "bad:object(x:string,x:integer)", "bad:object(name:string"]) {
    assert.throws(() => normalizeSpec({ name: "order", fields: parseFieldsFlag(raw) }));
  }
});

test("nested editor does not flatten required values, sibling names or enum options", async () => {
  const { starter, field, plan, readDesign } = await import("../gui/web/design.mjs");
  const d = starter();
  const obj = (name, properties) => ({ ...field(name,"object",true), properties });
  d.modules[0].fields = [{ ...obj("lines", [field("sku","string",true), { ...field("tags"), array:true },
    obj("details", [field("count","integer",true), { ...field("size","enum"), arg:"S,M" }])]), array:true }];
  assert.equal(plan(readDesign(JSON.stringify(d))).modules[0].fields, shorthand);
  d.modules[0].fields[0].properties.push(field("sku"));
  assert.throws(() => plan(d), /Duplicate/);
});

test("the picker covers every generator field type and keeps advanced settings intact", async () => {
  const { available, starter, field, plan, exact, commands, readDesign } = await import("../gui/web/design.mjs");
  const { readFileSync, existsSync } = require("node:fs");
  const goSource = require("node:path").resolve(__dirname, "../internal/scaffold/spec.go");
  const d = starter();
  const args = { enum: "one,two", objectId: "externalModel", ref: "supplier", polymorphicRef: "category,supplier" };
  for (const runtime of ["node", "go"]) {
    d.runtime = runtime;
    const types = available(d, 0);
    if (runtime === "node") assert.deepEqual([...types].sort(), Object.keys(require("../utils/spec").FIELD_TYPES).sort());
    else if (existsSync(goSource)) {
      const catalog = readFileSync(goSource, "utf8").match(/types\s+= strings.Fields\("([^"]+)"/)[1].split(" ");
      assert.deepEqual([...types].sort(), catalog.sort());
    }
    d.modules[0].fields = types.map((type, i) => ({
      ...field("value" + i, type), arg: exact.includes(type) ? "18,2" : args[type] || "",
      ...(type === "object" ? { properties: [field("code")] } : {}),
    }));
    const command = commands(plan(readDesign(JSON.stringify(d)))).find(tokens => tokens[1] === "product");
    assert.equal(command.includes("--files"), runtime === "go");
    if (runtime === "node") normalizeSpec({ name: "product", fields: parseFieldsFlag(command[command.indexOf("--fields") + 1]) });
    else assert.match(command.join(" "), /money\(18,2\)/);
  }
});

test("use ref for a local module in Node", async () => {
  const { starter, plan, field } = await import("../gui/web/design.mjs");
  const d = starter();
  d.runtime = "node";
  d.modules[0].fields.push({ ...field("group","objectId"), arg:"category" });
  assert.throws(() => plan(d), /ref/);
});

test("submodules generate after their parent and accept one safe path component", async () => {
  const { starter, plan, moduleSpec, commands } = await import("../gui/web/design.mjs");
  const d = starter(), child = moduleSpec("product/line");
  d.modules.unshift(child);
  assert.deepEqual(commands(plan(d))[2], ["add-sub-module","product","line"]);
  for (const name of ["../item", "unknown/line", "product/line/part", "product/routes"]) {
    child.name = name;
    assert.throws(() => plan(d));
  }
});

test("even opaque JSON arrays inside an object reject a single value", () => {
  const field = normalizeSpec({ name: "event", fields: parseFieldsFlag("payload:object(entries:json[])") }).fields[0];
  const validate = new Function("props", "ValidationError", ruleFor(field, "Event"));
  validate({ payload: { entries: [{ x: 1 }, { x: 2 }] } }, Error);
  assert.throws(() => validate({ payload: { entries: { x: 1 } } }, Error), /list/);
});

test("Go nested choices include embedded actor, attachment and objectId values", async () => {
  const { available, starter } = await import("../gui/web/design.mjs");
  for (const type of ["objectId", "actor", "attachment"]) assert.ok(available(starter(), 1).includes(type));
});
