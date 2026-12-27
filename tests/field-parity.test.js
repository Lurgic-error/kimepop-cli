const test = require("node:test");
const assert = require("node:assert/strict");
const { FIELD_TYPES, parseFieldsFlag, normalizeSpec, specFileBody } = require("../utils/spec");
const { generateFieldRules } = require("../generators/fieldRules");
const { generateSchema } = require("../generators/schema");
const vectors = require("./field-values.json");

function compile(fields) {
  return normalizeSpec({ name: "parcel", fields: parseFieldsFlag(fields) });
}

test("both Node entry points cover all 42 Go types", async () => {
  const { available, starter, plan, field, commands } = await import("../gui/web/design.mjs");
  const d = starter();
  const catalog = available(d, 0);
  d.runtime = "node";
  assert.equal(catalog.length, 42);
  assert.deepEqual(available(d, 0), catalog);
  assert.deepEqual(Object.keys(FIELD_TYPES).sort(), [...catalog].sort());
  d.modules[0].fields = [field("photo","image"), field("serial","sequence"), {...field("total","money"),arg:"30,6"}];
  assert.equal(commands(plan(d))[1][3], "photo:image,serial:sequence,total:money(30,6)");
});

for (const [type, valid, invalid] of vectors) {
  test("Go field contract " + type, () => {
    const spec = compile("sample:" + type);
    const body = specFileBody(spec);
    assert.deepEqual(specFileBody(normalizeSpec(body)), body);
    const out = {};
    new Function("require","module",generateFieldRules(spec))(p => require(p.replace("../../../core","../templates/core")),out);
    out.exports.parcelFieldRules({ sample: valid });
    for (const sample of invalid) assert.throws(() => out.exports.parcelFieldRules({ sample }));
    assert.doesNotThrow(() => new Function(generateSchema(spec)));
  });
}

test("invalid options fail closed before generation", () => {
  for (const decl of ["decimal", "decimal(2,2)", "money(39,0)", "percentage(4,-1)", "polymorphicRef", "polymorphicRef(x,x)", "file!", "sequence[]", "encrypted[]", "object(key:secret)", "uuid(abc)"]) {
    assert.throws(() => compile("sample:" + decl), decl);
  }
  for (const type of ["secret", "encrypted"]) {
    for (const option of ["index","unique","searchable","default","example","lowercase"]) {
      assert.throws(() => normalizeSpec({name:"parcel",fields:{sample:{type,[option]:true}}}));
    }
  }
});

test("advanced OpenAPI fields are exact, protected values are write-only and sequences are read-only", () => {
  const spec = compile("total:money(12,2),ident:sequence,pin:secret,privateNote:encrypted,due:dateOnly");
  const docs = require("../generators/swagger").generateSwagger(spec);
  assert.match(docs, /writeOnly/);
  assert.match(docs, /readOnly/);
  assert.match(docs, /pattern/);
  assert.match(docs, /additionalProperties/);
  assert.ok(!spec.sortableFields.includes("privateNote"));
});

test("nested objectId, actor and attachment fields work with the same syntax as Go", () => {
  const spec = compile("data:object(identifier:objectId,people:actor[],files:attachment[])");
  const code = generateSchema(spec);
  assert.match(code, /const \{ attachmentSchema \}/);
  assert.match(code, /const \{ actorSnapshotSchema \}/);
});

test("CLI lists the shared type catalog and usable syntax", () => {
  const help = require("node:child_process").execFileSync(process.execPath,
    [require.resolve("../bin/cli"), "field-types"], { encoding: "utf8" });
  for (const type of Object.keys(FIELD_TYPES)) assert.match(help, new RegExp("\\b" + type + "\\b"));
  assert.match(help, /money\(18,2\)/);
  assert.match(help, /object\(.+\)\[\]/);
});
