const test = require("node:test");
const assert = require("node:assert/strict");
let blank, moduleSpec, field, plan, servicePlans, commands, readDesign, checkPlacement, lib;
test.before(async () => {
  lib = await import("../gui/web/design.mjs");
  ({ blank, moduleSpec, field, plan, servicePlans, commands, readDesign, checkPlacement } = lib);
});
const design=()=>({...blank(),name:"shop",runtime:"node",nodeDatabase:"mysql", iam:"standalone",iamRuntime:"go", iamDatabase:"sqlite",
  serviceProfiles:[{name:"billing",runtime:"go",database:"postgres"}],
  modules:[moduleSpec("product"), {...moduleSpec("invoice"),service:"billing",fields:[field("receipt","file")]},{...moduleSpec("invoice/line"),service:"billing"}]});
const parse=d=>readDesign(JSON.stringify(d));
test("a saved service keeps its own database, runtime and generated file flags",()=>{
  const draft=design();
  const approved=plan(parse(draft));
  assert.deepEqual(approved.serviceProfiles,draft.serviceProfiles);
  const [main,service,iam]=servicePlans(approved);
  assert.deepEqual([main.runtime,main.database],["node","mysql"]);
  assert.deepEqual([iam.runtime,iam.database,iam.iam],["go","sqlite","embedded"]);
  assert.deepEqual([service.runtime,service.database],["go","postgres"]);
  assert.deepEqual(commands(service)[0],["new","billing","--db","postgres"]);
  assert.ok(commands(service)[1].includes("--files"));
  assert.ok(!commands(service)[2].includes("--files"));
  for(const group of [main,service,iam])assert.equal(group.serviceProfiles,undefined);
  draft.iam="embedded";delete draft.iamRuntime;delete draft.iamDatabase;
  draft.runtime="go";
  draft.serviceProfiles=[{name:"billing",runtime:"node",database:"mongodb"}];
  const other=servicePlans(plan(parse(draft)))[1];
  assert.deepEqual([other.runtime,other.database],["node","mongodb"]);
  assert.ok(!commands(other)[1].includes("--files"));
});
test("service-specific limits apply to the owning module and children",()=>{
  const draft=design();
  draft.modules[2].name="invoice/testdata";
  assert.throws(()=>plan(draft),/reserved by Go/);
  draft.modules[2].name="invoice/line";
  draft.modules[1].fields=[field("amount","encrypted")];
  for (const database of ["mysql","mongodb"]) {
    draft.serviceProfiles[0].database=database;
    const billing=servicePlans(plan(parse(draft))).find(s=>s.name==="billing");
    assert.equal(billing.database,database);
    assert.ok(billing.modules.some(m=>m.fields.includes("amount:encrypted")));
  }
  for (const database of ["sqlserver","oracle"]) {
    draft.serviceProfiles[0].database=database;
    assert.throws(()=>plan(draft),/encrypt/i);
  }
  draft.serviceProfiles[0].database="mysql";
  draft.modules[1].fields=[];
  draft.modules[1].fields.push({...field("owner","ref"),arg:"product"});
  assert.throws(()=>plan(draft),/across service/);
  draft.modules[1].fields=[];
  assert.doesNotThrow(()=>checkPlacement(draft,draft.modules[1],moduleSpec("invoice")));
});
test("unknown, conflicting or stale service settings are rejected on import and export",()=>{
  const sample=design();const one=sample.serviceProfiles[0];
  const malformed=[null,{},[null],[one,one],...[{name:'shop'},{name:"identity"},{name:"empty"},{name:"BILLING"},{name:"../billing"},{runtime:"python"},{database:"shell"},{runtime:"node",database:"oracle"},{cli:"custom"}].map(changes=>[{...one,...changes}])];
  for(const serviceProfiles of malformed){
    const d={...sample,serviceProfiles};
    assert.throws(()=>parse(d),/service/i);
    assert.throws(()=>plan(d),/service/i);
    assert.throws(()=>servicePlans(d),/service/i);
  }
  const e={...sample,enterprise:true,runtime:"go"};delete e.iam;delete e.iamDatabase;delete e.iamRuntime;
  assert.throws(()=>plan(e),/enterprise/i);
});
