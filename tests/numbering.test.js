const test = require("node:test");
const assert = require("node:assert/strict");
const { parseFieldsFlag, normalizeSpec, specFileBody } = require("../utils/spec");

const statuses = ["draft","approved","cancelled"];
const syntax = "serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled)";
const options = {gapless:true, reserveUntil:"approved", voidOn:"cancelled"};
test("sequence options round-trip from both designers through the Node CLI", async () => {
  const {starter,field,plan,readDesign} = await import("../gui/web/design.mjs");
  for (const runtime of ["node","go"]) {
    const d = starter();
    d.runtime = runtime;
    d.modules[0].statuses = statuses;
    d.modules[0].fields = [{...field("serial","sequence"),numbering:options}];
    const fields = plan(readDesign(JSON.stringify(d))).modules[0].fields;
    assert.equal(fields,syntax);
    const spec = normalizeSpec({name:"ticket",statuses,fields:parseFieldsFlag(fields)});
    assert.deepEqual(specFileBody(spec).fields.serial.numbering, {format:"{number}",start:1,...options});
    d.modules[0].statuses = ["draft","approved"];
    assert.throws(()=>plan(d), /cancelled/);
  }
});
test("reject unsafe and ambiguous sequence declarations", () => {
  for (const args of ["gapless,gapless", "voidOn:approved,voidOn:cancelled", "reserveUntil:draft",
    "reserveUntil:missing","voidOn:archived","reserveUntil:approved,voidOn:approved","gapless:no","other"]) {
    assert.throws(()=>normalizeSpec({name:"ticket",statuses:[...statuses,"archived"],fields:parseFieldsFlag("serial:sequence("+args+")")}),args);
  }
  for (const numbering of [{gapless:"true"},{reserveUntil:2},{voidOn:[]},{voidOn:"approved",reserveUntil:"approved"}]) {
    assert.throws(()=>normalizeSpec({name:"ticket",statuses,fields:{serial:{type:"sequence",numbering}}}));
  }
});

test("changing the starting value cannot skip already active numbers", async () => {
  const {bindFields} = require("../templates/core/db/fieldPersistence");
  const numbering = {gapless:true,format:"A-{number}",start:7};
  const counters = new Map();
  const db = { collection:()=>({
    async findOneAndUpdate({_id},update) {
      const value = counters.get(_id) || {value:0,...update.$setOnInsert};
      value.value += update.$inc.value;
      counters.set(_id,value);
      return value;
    },
    async insertOne() {}
  }) };
  const binding = bindFields({db,schema:{$kimepop:{module:"ticket",fields:[{name:"serial",type:"sequence",numbering}]}}});
  const next = id => binding.prepare({createdBy:{userId:"tester"}},id,true,{inTransaction:()=>true});
  assert.equal((await next("first")).serial,"A-7");
  numbering.start = 100;
  assert.equal((await next("second")).serial,"A-8");
});

test("OpenAPI reports server-owned number states only on reads", () => {
  const spec = normalizeSpec({name:"ticket",statuses,fields:parseFieldsFlag(syntax)});
  const doc = require("../generators/swagger").generateSwagger(spec);
  assert.match(doc,/numberStates/);
  assert.match(doc,/reserved/);
});

test("fiscal numbering separates July rollover and preserves the same scope until next July", () => {
  const { series } = require("../templates/core/utils/numbering");
  const field = {
    name: "serial",
    numbering: { format: "{scope}-{fiscalYear}-{number}", scope: "branch", fiscalMonth: 7 },
  };
  const reference = (date, branch = "A") => series("invoice", field, { branch }, date);
  const june = reference("2026-06-30T23:59:59.999Z");
  const july = reference("2026-07-01T00:00:00.000Z");
  assert.equal(june.pattern, "A-2025-{number}");
  assert.equal(july.pattern, "A-2026-{number}");
  assert.notEqual(june.key, july.key);
  assert.notEqual(july.key, reference("2026-07-01T00:00:00.000Z", "B").key);
  assert.equal(july.key, reference("2027-06-30T23:59:59.999Z").key);
  assert.notEqual(july.key, reference("2027-07-01T00:00:00.000Z").key);
});
