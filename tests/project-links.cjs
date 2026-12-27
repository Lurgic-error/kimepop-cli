const test=require("node:test");
const assert=require("node:assert/strict");
const {contracts}=require("../templates/core/service-links/contract");
const example=require("./fixtures/service-links.json");
test("a receiver must confirm the exact integration, service, version, trace and attempt",async()=>{
 const {deliveryReceipt}=await import("../gui/web/project-links.mjs");
 const link=example.integrations[0];
 const attempt={id:link.id,operation:link.protocol,traceId:"1".repeat(32),spanId:"2".repeat(16)};
 const receipt={id:link.id,operation:"receive",traceId:attempt.traceId,parentSpanId:attempt.spanId,spanId:"3".repeat(16),status:201};
 const target={service:link.target,integrations:[link],traces:[receipt]};
 assert.deepEqual(deliveryReceipt(link,attempt,target),receipt);
 for(const delta of [{parentSpanId:"4".repeat(16)},{parentSpanId:undefined},{traceId:"5".repeat(32)},{operation:"event"},{id:"other"},{status:400},{spanId:attempt.spanId}]){
   assert.equal(deliveryReceipt(link,attempt,{...target,traces:[{...receipt,...delta}]}),null);
 }
 assert.equal(deliveryReceipt(link,attempt,{...target,traces:[receipt,receipt]}),null);
 assert.equal(deliveryReceipt(link,attempt,{...target,traces:[]}),null);
 for(const delta of [{service:"other"},{integrations:[]},{integrations:[{...link,version:2}]},{integrations:[{...link,enabled:false}]}]){
   assert.throws(()=>deliveryReceipt(link,attempt,{...target,...delta}));
 }
 assert.throws(()=>deliveryReceipt(link,{...attempt,id:"other"},target));
});
test("delivery summaries distinguish inactive, idle, pending, open, failed and completed queues",async()=>{
 const {deliveryHealth}=await import("../gui/web/project-links.mjs");
 const item={enabled:true,breaker:"closed",sent:0,succeeded:0,pending:0,dead:0,failed:0};
 assert.equal(deliveryHealth(item),"No attempts yet");
 assert.equal(deliveryHealth({...item,enabled:false}),"Disabled");
 assert.equal(deliveryHealth({...item,sent:1,pending:1}),"Delivery pending");
 assert.equal(deliveryHealth({...item,sent:1,dead:1}),"Failed deliveries");
 assert.equal(deliveryHealth({...item,sent:1,succeeded:1}),"Last delivery succeeded");
 assert.equal(deliveryHealth({...item,sent:1,breaker:"open"}),"Circuit open");
 assert.equal(deliveryHealth({...item,sent:1,breaker:"half-open"}),"Recovery trial");
 assert.equal(deliveryHealth({...item,sent:2,succeeded:1}),"Outcome unconfirmed");
});
test("integration failure rate describes only attempts with a recorded outcome",async()=>{
 const {attemptFailureRate}=await import("../gui/web/project-links.mjs");
 assert.equal(attemptFailureRate({failed:0,succeeded:0,sent:2}),"—");
 assert.equal(attemptFailureRate({failed:0,succeeded:1,sent:3}),"0% (0 of 1)");
 assert.equal(attemptFailureRate({failed:1,succeeded:2,sent:4}),"33.3% (1 of 3)");
 assert.equal(attemptFailureRate({failed:1,succeeded:9999}),"<0.1% (1 of 10000)");
 assert.equal(attemptFailureRate({failed:9999,succeeded:1}),">99.9% (9999 of 10000)");
 assert.equal(attemptFailureRate({failed:3,succeeded:0}),"100% (3 of 3)");
});
const field=(name,type="string",required=false)=>({name,type,required,array:false,arg:""});
async function model(){
 const lib=await import("../gui/web/project-links.mjs");
 const {architectureFor,ownersOf}=await import("../gui/web/project-model.mjs");
 const design={name:"orders",runtime:"go",database:"sqlite",nodeDatabase:"sqlite",modules:[
   {name:"order",statuses:[],fields:[field("code","string",true),field("count","integer"),field("sent","boolean"),field("password"),field("otherToken"),{...field("secondary"),options:{sensitive:true}},{...field("many"),array:true}]},
   {name:"invoice",service:"invoicing",statuses:[],fields:[field("reference","string",true),field("quantity","integer"),field("delivered","boolean")]},
 ]};
 const services=ownersOf(design);
 return {lib,design,ctx:{a:architectureFor(design),modules:design.modules,services}};
}
test("visual bindings use actual public scalars, paths, operation grants and the generated protocol",async()=>{
 const {lib,ctx,design}=await model();
 const link=lib.connection(ctx,"orders","invoicing");
 assert.equal(link.enabled,false);
 assert.deepEqual(lib.fieldsFor(ctx,link,"source").map(f=>f.name),["code","count","sent"]);
 assert.equal(link.path,"/api/v1/invoices");
 assert.equal(link.permission,"invoice:create");
 assert.equal(link.trigger,"create");
 assert.equal(link.topic,"");
 assert.equal(link.targetModule,"invoice");
 assert.deepEqual(link.mappings,[]);
 const current=structuredClone(example.integrations[0]);
 const next=lib.checkedProject(ctx,current);
 assert.deepEqual(contracts({version:1,service:"orders",integrations:next.integrations}).integrations,[current]);
 assert.equal(ctx.a.integrations.length,0);
 design.modules[1].behavior={basePath:"billing-documents",permissions:{create:"billing:create"}};
 const other=lib.connection(ctx,"orders","invoicing");
 assert.equal(other.path,"/api/v1/billing-documents");
 assert.equal(other.permission,"billing:create");
 assert.throws(()=>lib.checkedProject(ctx,current),/route|permission/);
});
test("machine delivery cannot satisfy human assignments on the receiving service", async()=>{
 const {lib,ctx,design}=await model();
 design.modules[1].behavior={recordScope:"assigned"};
 const link=structuredClone(example.integrations[0]);
 assert.throws(()=>lib.checkedProject(ctx,link),/human/i);
 link.enabled=false;
 assert.equal(lib.checkedProject(ctx,link).integrations[0].enabled,false);
});
test("a dry run rejects undisclosed input and models zero, false and public string transforms",async()=>{
 const {lib,ctx}=await model();
 const d=structuredClone(example.integrations[0]);
 d.mappings.push({from:"sent",to:"delivered",type:"boolean",transform:"copy",required:false});
 const result=lib.simulate(d,'{"code":"abc","count":0,"sent":false}');
 assert.deepEqual(result,{reference:"ABC",quantity:0,delivered:false});
 assert.throws(()=>lib.simulate(d,'{"code":"a","secret":"fixture"}'),/only|mapped/i);
 assert.throws(()=>lib.simulate(d,'{"count":2}'),/code/);
 assert.throws(()=>lib.simulate(d,'{"code":"abc","count":2.5}'),/integer/);
 assert.throws(()=>lib.simulate(d,'{"code":"abc","count":9007199254740993}'),/integer/);
 assert.throws(()=>lib.simulate(d,'{"code":"abc","sent":0}'),/boolean/);
 assert.throws(()=>lib.simulate(d,'[]'),/object/i);
 assert.throws(()=>lib.simulate(d,"x".repeat(65700)),/64/);
 assert.equal(ctx.a.integrations.length,0);
});
test("the draft cannot bypass ownership, operation, mapping, version, or target validation",async()=>{
 const {lib,ctx,design}=await model();
 const link=example.integrations[0];
 const invalid=[
  {protocol:"https"}, {path:"/api/v1/profile"}, {source:"unknown"}, {targetModule:"order"},
  {trigger:"changeStatus"},{permission:"admin:create"},{mappings:[link.mappings[1]]},
  {mappings:[{...link.mappings[0],from:"count"}]},{mappings:[{...link.mappings[0],from:"password"}]},
  {mappings:[{...link.mappings[0],from:"otherToken"}]},{mappings:[{...link.mappings[0],from:"secondary"}]},
  {mappings:[{...link.mappings[0],from:"many"}]}, {mappings:[{...link.mappings[0],required:false}]}
 ];
 for(const ch of invalid)assert.throws(()=>lib.checkedProject(ctx,{...link,...ch}),undefined,JSON.stringify(ch));
 ctx.a=lib.checkedProject(ctx,link);
 assert.throws(()=>lib.checkedProject(ctx,{...link,protocol:"rest",topic:""},link.id),/version/);
 assert.equal(lib.checkedProject(ctx,{...link,enabled:false},link.id).integrations[0].enabled,false);
 assert.throws(()=>lib.checkedProject(ctx,{...link,id:"changed"},link.id),/identity|ID/);
 design.modules[1].behavior={actions:["list","find"]};
 assert.throws(()=>lib.checkedProject(ctx,link,link.id),/create/);
});
test("existing event contracts keep optional ordering and require a version for ordered delivery",async()=>{
 const {validateArchitecture,checkContractRevision}=await import("../gui/web/project-model.mjs");
 const {ctx}=await model();
 const saved=structuredClone(example.integrations[0]);
 const check=(link)=>validateArchitecture({...ctx.a,integrations:[link]},ctx.services,ctx.modules);
 assert.equal(Object.hasOwn(saved,"ordered"),false);
 check(saved);
 assert.throws(()=>check({...saved,order:true}),/fields/);
 assert.throws(()=>check({...saved,ordered:"true"}),/ordering/);
 const ordered={...saved,ordered:true};
 assert.throws(()=>checkContractRevision([saved],[ordered]),/version/);
 ordered.version++;
 checkContractRevision([saved],[ordered]);
 check(ordered);
 assert.throws(()=>check({...ordered,protocol:"http"}),/ordering/);
 ctx.services[0].runtime="node";
 assert.throws(()=>check(ordered),/Go on both/);
 check(saved);
});
test("saving a project rejects unreviewed delivery routes, disabled actions and invalid target fields",async()=>{
 const {projectModel:{validateArchitecture}}=await import("../gui/web/design.mjs");
 const {ctx}=await model();
 const link=structuredClone(example.integrations[0]);
 ctx.a.integrations.push(link);
 const check=()=>validateArchitecture(ctx.a,ctx.services,ctx.modules);
 check();
 const target=ctx.modules[1];
 target.behavior={permissions:{create:"manager:approve"}};
 assert.throws(check,/permission/);
 target.behavior={actions:["list"]};
 assert.throws(check,/create/);
 target.behavior={basePath:"debits"};
 assert.throws(check,/route/);
 target.behavior={computed:{reference:{}}};
 assert.throws(check,/computed/);
 target.behavior={};
 link.mappings[0].required=false;
 assert.throws(check,/required/);
 link.mappings[0].required=true;
 ctx.modules[0].behavior={actions:["list"]};
 assert.throws(check,/operation/);
 ctx.modules[0].behavior={};
 for(const entity of [...ctx.a.services,...ctx.a.resources]) {
   entity.archived=true;
   assert.throws(check,/rchiv/);
   link.enabled=false;
   check();
   entity.archived=false;
   link.enabled=true;
 }
});
test("an installed contract cannot change without a version bump or bypass field checks",async()=>{
 const {ctx}=await model();
 const {checkContractRevision}=await import("../gui/web/project-model.mjs");
 const link=structuredClone(example.integrations[0]);
 checkContractRevision([link],[{...link,enabled:false}]);
 assert.throws(()=>checkContractRevision([link],[{...link,version:0}]),/version/);
 assert.throws(()=>checkContractRevision([link],[{...link,permission:"owner:create"}]),/version/);
 checkContractRevision([link],[{...link,permission:"owner:create",version:2}]);
 const a={...ctx.a,integrations:[link]};
 const services=ctx.services;
 const {architectureReview}=require("../gui/workspace-architecture");
 const sources=new Map(services.map(s=>[s.name,{snap:{design:{modules:ctx.modules.filter(m=>(m.service||"orders")===s.name)}}}]));
 const review=next=>architectureReview("",{view:{services},sources,metadata:{architecture:a}},{...a,integrations:[next]});
 assert.throws(()=>review({...link,path:"/api/v1/unknown",version:2}),/contract|route|architecture/);
 assert.throws(()=>review({...link,topic:"reassigned"}),/version|contract|architecture/);
});

test("the generation host checks the compiled modules independently of browser metadata",async()=>{
 const {ctx,design}=await model();
 const {plan}=await import("../gui/web/design.mjs");
 const {validatePlannedLinks}=require("../gui/architecture");
 design.enterprise=false;
 for(const m of design.modules) { m.domain="";m.fields=m.fields.slice(0,2); }
 const {architectureFor}=await import("../gui/web/project-model.mjs");
 design.architecture={...architectureFor(design),integrations:structuredClone(example.integrations)};
 const original=plan(design);
 const validate=d=>validatePlannedLinks(ctx.services,d);
 validate(original);
 for(const change of [
   d=>d.modules[1].fields="reference:integer!,quantity:integer",
   d=>d.modules[0].fields="private:string!,count:integer",
   d=>d.modules[1].behavior={actions:["find"]},
   d=>d.architecture.integrations[0].path="/api/v1/customers",
   d=>d.architecture.integrations[0].permission="invoice:wrong",
   d=>d.architecture.integrations[0].mappings[0].required=false,
 ]){const next=structuredClone(original);change(next);assert.throws(()=>validate(next));}
});
test("service field selectors omit private or conditionally visible fields",async()=>{
 const {ctx,lib}=await model();
 const link=lib.connection(ctx,"orders","invoicing");
 for(const key of ["inputOnly","mask","readPermission","writePermission","classification","visibleWhen","copyOf"]){
    const f=ctx.modules[0].fields[0];
    f[key]=true;
    assert.ok(!lib.fieldsFor(ctx,link,"source").some(f=>f.name==="code"),key);
    delete f[key];
 }
});

test("command triggers require a declared operation with two Go owners",async()=>{
 const {lib,ctx,design}=await model();
 const m=ctx.modules[0];
 m.behavior={actions:["create"],customActions:{issue:{method:"PATCH",event:"ORDER_GRANTED"}}};
 assert.deepEqual(lib.triggers(m),["create","action:issue"]);
 const link={...lib.connection(ctx,"orders","invoicing"),enabled:true,trigger:"action:issue",
 mappings:[{from:"code",to:"reference",type:"string",transform:"copy",required:true}]};
 ctx.a.integrations=[link];
 const {validateArchitecture}=await import("../gui/web/project-model.mjs");
 const check=()=>validateArchitecture(ctx.a,ctx.services,design.modules);
 check();
 ctx.services[1].runtime="node";
 assert.throws(check,/Go/);
 ctx.services[1].runtime="go";
 delete m.behavior.customActions.issue;
 assert.throws(check,/source operation/);
});

test("receipt schemas describe create and replay on both owners and only replace exact generated API files",async t=>{
 const fs=require("node:fs"),path=require("node:path");
 const root=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"kp-link-acknowledgements-"));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {ctx}=await model();
 const services=ctx.services;
 services[1].runtime="node";
 const link={...structuredClone(example.integrations[0]),protocol:"rest",topic:"",receiptField:"invoiceRef"};
 const a={...ctx.a,integrations:[link]};
 const {architectureReview}=require("../gui/workspace-architecture");
 const {architectureFiles}=require("../gui/architecture");
 const sources=new Map(services.map(s=>[s.name,{snap:{design:{modules:ctx.modules.filter(m=>(m.service||"orders")===s.name)}}}]));
 const prior=architectureFiles(services,a);
 for(const [name,bytes] of Object.entries(prior)){
   fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});
   if(!name.endsWith("openapi.json")){fs.writeFileSync(path.join(root,name),bytes);continue}
   const document=JSON.parse(bytes);
   const responses=document.paths[link.path].post.responses;
   for(const status of [201,200]){
     const response=responses[status];
     assert.equal(response.headers?.["X-Kimepop-Receipt"]?.required,true,"receipt header for "+status);
     const schema=response.content["application/json"].schema;
     assert.deepEqual(schema.required,status===201?["success"]:["success","duplicate"]);
     assert.deepEqual(schema.properties.success.enum,[true]);
     if(status===200)assert.deepEqual(schema.properties.duplicate.enum,[true]);
     assert.equal(schema.properties.invoiceRef,undefined,"a client field is not a response body property");
     responses[status]={description:response.description};
   }
   assert.equal(responses[409].headers,undefined);
   fs.writeFileSync(path.join(root,name),JSON.stringify(document,null,2)+"\n");
 }
 const updated={...a,integrations:[{...link,version:2,receiptField:"orderRef"}]};
 const review=()=>architectureReview(root,{view:{services},sources,metadata:{architecture:a}},updated);
 const plan=review();
 for(const owner of ["orders","invoicing"]){
   const name="services/"+owner+"/integrations/openapi.json";
   const change=plan.find(c=>c.rel===name);
   assert.ok(change,name);
   assert.doesNotMatch(String(change.old.data),/X-Kimepop-Receipt/);
   assert.match(String(change.next.data),/X-Kimepop-Receipt/);
   const filename=path.join(root,name);
   fs.writeFileSync(filename,String(change.old.data).replace("Created","Locally documented"));
   assert.throws(review,/local edits/);
   assert.match(fs.readFileSync(filename,"utf8"),/Locally documented/);
   fs.writeFileSync(filename,change.old.data);
 }
});

test("contract upgrade recognizes both earlier Go client files but preserves local edits",async t=>{
 const fs=require("node:fs"),path=require("node:path");
 const root=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"kp-link-upgrade-"));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {ctx}=await model();
 const link=structuredClone(example.integrations[0]);
 const a={...ctx.a,integrations:[link]};
 const services=ctx.services;
 const {architectureReview}=require("../gui/workspace-architecture");
 const {architectureFiles}=require("../gui/architecture");
 const sources=new Map(services.map(s=>[s.name,{snap:{design:{modules:ctx.modules.filter(m=>(m.service||"orders")===s.name)}}}]));
 const prior=architectureFiles(services,a,{previousGo:true});
 for(const [name,bytes] of Object.entries(prior)){
  fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});
  fs.writeFileSync(path.join(root,name),bytes);
 }
 const updated={...a,integrations:[{...link,version:2}]};
 const review=()=>architectureReview(root,{view:{services},sources,metadata:{architecture:a}},updated);
 const plan=review();
 const port="services/orders/integrations/senders.go";
 const sender=plan.find(c=>c.rel===port);
 assert.ok(sender&&!sender.old);
 assert.match(String(sender.next.data),/Sender_record_invoice/);
 fs.writeFileSync(path.join(root,port),"// authored implementation\n");
 assert.throws(review,/local edits/);
 assert.match(fs.readFileSync(path.join(root,port),"utf8"),/authored implementation/);
 fs.unlinkSync(path.join(root,port));
 for(const owner of ["orders","invoicing"]){
  for(const file of ["client.go","client_test.go"]){
   const name="services/"+owner+"/integrations/"+file;
   const change=plan.find(c=>c.rel===name);
   assert.ok(change,name);
   assert.deepEqual(change.old.data,prior[name]);
   assert.doesNotMatch(String(change.old.data),/Version_record_invoice/);
   assert.match(String(change.next.data),/Version_record_invoice/);
   fs.appendFileSync(path.join(root,name),"// authored note\n");
   assert.throws(review,/local edits/);
   assert.match(fs.readFileSync(path.join(root,name),"utf8"),/authored note/);
   fs.writeFileSync(path.join(root,name),prior[name]);
  }
 }
});

test("scheduled deliveries validate in the editor and worker and use strictly future UTC slots", async () => {
  const { lib, ctx } = await model();
  const { firstSlot } = require("../templates/core/service-links/contract");
  const link = example.integrations[0];
  const runtime = (l) => contracts({ version:1,service:"orders",integrations:[l] }).integrations[0];
  const now = Date.parse("2028-02-29T20:07:00Z");
  for(const [deliverAt,expected] of [["minute","2028-02-29T20:08:00Z"],["hour","2028-02-29T21:00:00Z"],["20:07","2028-03-01T20:07:00Z"],["21:07","2028-02-29T21:07:00Z"]]){
    const scheduled={...link,deliverAt};
    assert.deepEqual(lib.checkedProject(ctx, scheduled).integrations[0],scheduled);
    assert.deepEqual(runtime(scheduled),scheduled);
    assert.equal(firstSlot(deliverAt,now),Date.parse(expected));
  }
  for(const deliverAt of ["",null,"24:00","00:60","3:45","hour\n",123,["hour"],"*/5 * * * *"]){
    assert.throws(()=>lib.checkedProject(ctx,{...link,deliverAt}));
    assert.throws(()=>runtime({...link,deliverAt}));
  }
  const rest={...link,deliverAt:"hour",protocol:"rest",topic:""};
  assert.throws(()=>lib.checkedProject(ctx,rest));
  assert.throws(()=>runtime(rest));
});

test("transition-specific contracts refuse stale, reversed and unowned workflow edges",async()=>{
  const {ctx,lib}=await model();
  const source=ctx.modules[0];
  source.statuses=["open","held","failed"];
  source.behavior={transitions:{open:["held"],held:["failed"],failed:["open"]}};
  const link={...example.integrations[0],trigger:"changeStatus",transition:["failed","open"]};
  const runtime=l=>contracts({version:1,service:"orders",integrations:[l]}).integrations[0];
  assert.deepEqual(lib.checkedProject(ctx,link).integrations,[link]);
  assert.deepEqual(runtime(link),link);
  for(const transition of [null,[],["open"],["open","open"],["failed","open","held"],["","a"],[0,"held"],"held"]){
    assert.throws(()=>lib.checkedProject(ctx,{...link,transition}));
    assert.throws(()=>runtime({...link,transition}));
  }
  assert.throws(()=>runtime({...link,trigger:"create"}));
  assert.throws(()=>lib.checkedProject(ctx,{...link,transition:["open","failed"]}));
  ctx.a.integrations=[link];
  assert.throws(()=>lib.checkedProject(ctx,{...link,transition:["open","held"]},link.id),/version/);
  source.behavior.transitions.failed=[];
  assert.throws(()=>lib.checkedProject(ctx,link,link.id),/transition/);
});

test("a nested REST intake requires the correct receiver parent and exact owned collection path",async()=>{
 const {lib,design}=await model();
 const {architectureFor,ownersOf}=await import("../gui/web/project-model.mjs");
 design.modules[0].fields.push(field("invoiceKey","string",true));
 design.modules[1].behavior={basePath:"ledger"};
 design.modules.push({name:"invoice/entry",service:"invoicing",statuses:[],fields:[field("reference","string",true)]});
 const ctx={a:architectureFor(design),services:ownersOf(design),modules:design.modules};
 assert.ok(lib.endpoints(ctx,"invoicing","target").some(m=>m.name==="invoice/entry"));
 const link={...example.integrations[0],targetModule:"invoice/entry",protocol:"rest",topic:"",
  ...lib.destination(design.modules[2],ctx),mappings:[
    {from:"code",to:"reference",required:true,type:"string",transform:"copy"},
    {from:"invoiceKey",to:"invoice",required:true,type:"string",transform:"copy"}
  ]};
 assert.equal(link.path,"/api/v1/ledger/entries");
 assert.equal(link.permission,"entry:create");
 const {validateArchitecture}=await import("../gui/web/project-model.mjs");
 const proposal=lib.checkedProject(ctx,link);
 assert.doesNotThrow(()=>validateArchitecture(proposal,ctx.services,ctx.modules));
 const wrong=structuredClone(proposal);
 wrong.integrations[0].path="/api/v1/ledger/others";
 assert.throws(()=>validateArchitecture(wrong,ctx.services,ctx.modules),/route/);
 assert.deepEqual(lib.checkedProject(ctx,link).integrations,[link]);
 assert.deepEqual(contracts({version:1,service:"invoicing",integrations:[link]}).integrations,[link]);
 for(const update of [l=>l.mappings.pop(),l=>l.mappings[1].required=false,l=>l.mappings[1].transform="trim",
    l=>l.path="/api/v1/others/entries",l=>l.targetModule="another/entry",l=>l.sourceModule="invoice/entry"]){
   const invalid=structuredClone(link);update(invalid);
   assert.throws(()=>lib.checkedProject(ctx,invalid));
 }
 ctx.a.resources.find(r=>r.name==="invoice").archived=true;
 assert.throws(()=>lib.checkedProject(ctx,link));
});

test("trace deliveries keeps retries distinct and excludes other workflows, versions and owners",async()=>{
 const {traceAttempts}=await import("../gui/web/project-links.mjs");
 const link=example.integrations[0];
 const second={...link,id:"two",target:"other"};
 const third={...second,id:"three",sourceModule:"another"};
 const links=[link,second,third];
 const sample={id:link.id,operation:link.protocol,traceId:"1".repeat(32),spanId:"2".repeat(16)};
 const next={...sample,spanId:"3".repeat(16)};
 const outgoing={...sample,id:second.id,spanId:"4".repeat(16)};
 const source={service:link.source,integrations:links,traces:[sample,next,outgoing,{...sample,id:third.id},
   {...sample,operation:"receive"},{...sample,traceId:"a".repeat(32)}]};
 const match=s=>traceAttempts(links,link,sample,s);
 assert.deepEqual(match(source).map(r=>[r.link.id,r.attempt.spanId]),[[link.id,sample.spanId],[link.id,next.spanId],[second.id,outgoing.spanId]]);
 assert.equal(match({...source,integrations:[link,{...second,version:9}]}).length,2);
 for(const change of [{service:"other"},{traces:[next]},{traces:[sample,sample]},{integrations:[second]}])
   assert.throws(()=>match({...source,...change}),/attempt/);
});

test("a trace reused by two workflow changes never combines their deliveries or upgrades older evidence", async () => {
  const { traceAttempts } = await import("../gui/web/project-links.mjs");
  const primary = { ...example.integrations[0], trigger: "changeStatus", transition: ["open", "held"] };
  const links = [primary, { ...primary, id: "second" }, { ...primary, id: "reverse", transition: ["held", "open"] }];
  const sample = {
    id: primary.id, operation: primary.protocol, traceId: "1".repeat(32), spanId: "2".repeat(16),
    eventGroup: "3".repeat(32),
  };
  const legacy = { ...sample, spanId: "4".repeat(16) };
  delete legacy.eventGroup;
  const traces = [
    sample, { ...sample, spanId: "5".repeat(16), id: "second" },
    { ...sample, spanId: "6".repeat(16), eventGroup: "7".repeat(32) }, legacy,
    { ...legacy, id: "reverse", spanId: "8".repeat(16) },
  ];
  const match = (selected, recent = traces) => traceAttempts(links, primary, selected, {
    service: primary.source, integrations: links, traces: recent,
  }).map(row => row.attempt.spanId);
  assert.deepEqual(match(sample), [sample.spanId, traces[1].spanId]);
  assert.deepEqual(match(traces[2]), [traces[2].spanId]);
  assert.deepEqual(match(legacy), [legacy.spanId]);
  assert.throws(() => match(sample, [{...sample, eventGroup: traces[2].eventGroup}]), /attempt/);
});
