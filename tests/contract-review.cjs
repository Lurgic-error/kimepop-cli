const {test} = require("node:test");
const assert = require("node:assert/strict");

test("architecture diagnostics distinguish declared risks, enabled routes and missing evidence",async ()=>{
  const { contractReview } = await import("../gui/web/project-model.mjs");
  const sample = require("./fixtures/service-links.json");
  const link = sample.integrations[0];
  const architecture = {
    services: sample.services.map((s,i)=>({...s,id:String(i)})),
    integrations:[link,{...link,id:"second"}, {...link,id:"paused",enabled:false}],
    relations:[
      {from:"0",to:"1",kind:"http",method:"POST",contract:"issue",path:link.path,version:"v1",permission:link.permission},
      {from:"1",to:"0",kind:"http",method:"GET",contract:"fetch",path:"/orders",version:"v1"},
      {from:"2",to:"0",kind:"http",method:"GET",contract:"fetch",path:"/orders",version:"v2"},
      {from:"2",to:"0",kind:"data",contract:"read-only"},
      {from:"0",to:"external:carrier",kind:"external",contract:""},
      {from:"0",to:"external:possible",kind:"data",proposal:true}
    ]
  };
  const original = structuredClone(architecture);
  const report=contractReview(architecture);
  assert.deepEqual(report.duplicates,["record-invoice, second"]);
  assert.deepEqual(report.disabled,["paused"]);
  assert.deepEqual(report.noContract,["orders → carrier"]);
  assert.deepEqual(report.data,["other → orders · read-only"]);
  assert.deepEqual(report.noPermission,["invoicing → orders · fetch","other → orders · fetch"]);
  assert.deepEqual(report.versions,["orders · fetch · v1, v2"]);
  assert.deepEqual(report.shared,["orders · invoicing, other"]);
  assert.deepEqual(report.unbound,["invoicing → orders · fetch","other → orders · fetch"]);
  assert.deepEqual(architecture,original);
  const unrelated = contractReview({...architecture,relations:[],integrations:[link,{...link,trigger:"update",id:"edited"}]});
  assert.deepEqual(unrelated.duplicates,[]);
  assert.deepEqual(unrelated.shared,[]);
});

test("overlapping status deliveries name only links that could fire on the same transition", async () => {
  const { contractReview } = await import("../gui/web/project-model.mjs");
  const sample = require("./fixtures/service-links.json");
  const services = sample.services.map((service, i) => ({ ...service, id: String(i) }));
  const link = { ...sample.integrations[0], trigger: "changeStatus" };
  const held = { ...link, id: "held", transition: ["open", "held"] };
  const released = { ...link, id: "released", transition: ["held", "open"] };
  const duplicate = { ...held, id: "also-held", deliverAt: "minute" };
  const any = { ...link, id: "any" };
  const conflicts = (...integrations) => contractReview({ services, integrations }).duplicates;
  assert.deepEqual(conflicts(held, released, { ...held, id: "paused", enabled: false },
    { ...held, id: "other-tenant", tenant: "another" },
    { ...link, id: "edit", trigger: "update" }, { ...held, id: "retry", transition: ["failed", "held"] }), []);
  assert.deepEqual(conflicts(held, released, duplicate), ["also-held, held"]);
  assert.deepEqual(conflicts(any, held, released, duplicate), ["also-held, any, held", "any, released"]);
  assert.deepEqual(conflicts(released, held, any), ["any, released", "any, held"]);
  assert.deepEqual(conflicts(any, { ...any, id: "another" }), ["another, any"]);
});

test("reviewing workspace deliveries retains a target's human assignment requirement", async () => {
  const { publicBehavior } = require("../gui/workspace-architecture");
  const { architectureFor, validateArchitecture } = await import("../gui/web/project-model.mjs");
  const sample = require("./fixtures/service-links.json");
  const fields = (...names) => names.map((name, i) => ({name, type: i ? "integer" : "string", required: !i}));
  const modules = [
    {service: "orders", name: "order", fields: fields("code", "count")},
    {service: "invoicing", name: "invoice", fields: fields("reference", "quantity"),
      ...publicBehavior({recordScope: "assigned", privateConfig: "unrelated"})},
    {service: "other", name: "example", fields: fields("name")},
  ];
  const graph = architectureFor({name: "orders", modules}, sample.services);
  graph.integrations = structuredClone(sample.integrations);
  const validate = () => validateArchitecture(graph, sample.services, modules);
  assert.throws(validate, /requires a human assignment/);
  assert.deepEqual(modules[1].behavior, {recordScope: "assigned"});
  graph.integrations[0].enabled = false;
  assert.doesNotThrow(validate);
  graph.integrations[0].enabled = true;
  Object.assign(modules[1], publicBehavior({recordScope: "creator"}));
  assert.doesNotThrow(validate);
});

test("contract changes identify incompatible consumers and ignore reordering, added optional fields and retries",async()=>{
 const {contractChanges}=await import("../gui/web/project-model.mjs");
 const before=structuredClone(require("./fixtures/service-links.json").integrations[0]);
 const after=structuredClone(before);
 after.version++;
 after.retries++;
 after.mappings.reverse();
 after.mappings.push({...before.mappings[0],required:false,to:"memo"});
 assert.deepEqual(contractChanges(before,after),[]);
 after.mappings[0].required=true;
 after.mappings[1].type="number";
 after.mappings[1].from="total";
 after.mappings[2].required=true;
 after.path+="/lines";
 after.permission="line:create";
 const issues=contractChanges(before,after).join("\n");
 for(const issue of ["quantity is now required","reference changed type","reference now uses total","memo is a new required field","Collection path","Permission"])
   assert.ok(issues.includes(issue),issue);
 assert.match(contractChanges(before,{...before,mappings:before.mappings.slice(1)}).join(),/reference was removed/);
 assert.match(contractChanges(before,{...before,receiptField:"confirmation"}).join(),/Receipt/);
 assert.deepEqual(contractChanges(null,before),[]);
});

test("an enabled route with a different grant never verifies a declared consumer",async()=>{
 const {contractReview}=await import("../gui/web/project-model.mjs");
 const {services,integrations}=require("./fixtures/service-links.json");
 const link=integrations[0];
 const edge={from:"0",to:"1",kind:"http",method:"POST",contract:"issue",path:link.path,permission:"invoice:read"};
 const review=(relations,links=integrations)=>contractReview({services:services.map((s,i)=>({...s,id:String(i)})),integrations:links,relations});
 assert.deepEqual(review([edge]).grantMismatch,["orders → invoicing · issue · invoice:read ≠ invoice:create"]);
 assert.deepEqual(review([{...edge,permission:link.permission}]).grantMismatch,[]);
 assert.deepEqual(review([edge],[{...link,enabled:false}]).grantMismatch,[]);
 assert.deepEqual(review([{...edge,proposal:true}]).grantMismatch,[]);
 assert.deepEqual(review([{...edge,from:"2"}]).grantMismatch,[]);
});

test("receipt retention is opt-in, validated and versioned",async()=>{
 const {contracts}=require("../templates/core/service-links/contract");
 const {checkContractRevision}=await import("../gui/web/project-model.mjs");
 const before=structuredClone(require("./fixtures/service-links.json").integrations[0]);
 const after={...before,auditReceipts:true};
 const check=link=>contracts({version:1,service:link.source,integrations:[link]});
 assert.equal(Object.hasOwn(check(before).integrations[0],"auditReceipts"),false);
 assert.equal(check(after).integrations[0].auditReceipts,true);
 for(const v of [null,0,"true",false,{}])assert.throws(()=>check({...before,auditReceipts:v}));
 assert.throws(()=>checkContractRevision([before],[after]),/Increase the version/);
 assert.doesNotThrow(()=>checkContractRevision([before],[{...after,version:2}]));
});
