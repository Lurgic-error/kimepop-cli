const assert=require("node:assert/strict"), test=require("node:test");
const {randomUUID}=require("node:crypto");
async function setup(){
  const {scenario}=await import("../examples/designer/scenario.mjs");
  const {ownersOf}=await import("../gui/web/project-model.mjs");
  const lib=await import("../gui/web/project-report.mjs");
  const d=scenario();
  const a=d.architecture;
  const id=randomUUID();
  const req={id:"BILL-01",service:"beta",module:"entry",workflow:"",rule:"",
    operation:"GET /api/v1/entries",test:id,owner:"Billing",
    criteria:"Show current entries without markup <img src=x onerror=bad()>."};
  a.requirements=[req];
  const ctx={a,modules:d.modules,services:ownersOf(d)};
  const entry={id,name:"Read entries",collection:"Billing",module:"entry",route:req.operation,
    result:{runId:randomUUID(),source:"a".repeat(64),at:"2026-01-01T00:00:00.000Z",passed:true,status:200},stale:false};
  const evidence=new Map([["beta",{revision:entry.result.source,tests:[entry]}]]);
  return {ctx,req,entry,evidence,lib};
}
test("source links distinguish declarations from current file checks and block stale acceptance",async()=>{
  const {ctx,req,entry,evidence,lib}=await setup();
  const file={path:"internal/modules/entry/hooks.go",sha256:"b".repeat(64)};
  req.implementation={kind:"policy",dependency:"",files:[file]};
  const section=r=>r.sections.find(s=>s.title==="Source links");
  const planned=lib.projectReport(ctx,evidence);
  assert.equal(section(planned).body[0].at(-1),"Unchecked");
  const source={...file,service:req.service,module:req.module};
  const live={...ctx,evidence:async s=>evidence.get(s),sourceInventory:async()=>[source]};
  const report=await lib.prepareReport(live);
  assert.equal(section(report).body[0].at(-1),"Matched");
  for(const format of ["html","json","md"])assert.ok(lib.serializeReport(report,format).includes(file.path));
  assert.equal(entry.result.passed,true);
  assert.equal(report.rows[0].verdict,"Partially met");
  source.sha256="c".repeat(64);
  await assert.rejects(()=>lib.prepareReport(live),/BILL-01.*source/i);
  const changed=await lib.evidenceReview(live,[req.id]);
  assert.equal(changed.rows[0].state,"Source changed");
  assert.equal(changed.counts.gaps,1);
  const missing=await lib.evidenceReview({...live,sourceInventory:async()=>[]},[req.id]);
  assert.equal(missing.rows[0].state,"Source file missing");
  assert.equal(section(report).body[0].at(-1),"Matched");
});
test("logical domain in reports belongs to the exact module and appears only when declared",async()=>{
  const {ctx,evidence,lib}=await setup();
  const modules=r=>r.sections.find(s=>s.title==="Module catalogue");
  assert.ok(!modules(lib.projectReport(ctx,evidence)).head.includes("Logical domain"));
  ctx.a.resources.find(m=>m.service==="beta"&&m.name==="entry").logicalDomain="Operations";
  const report=lib.projectReport(ctx,evidence);
  const {head,body}=modules(report);
  const index=head.indexOf("Logical domain");
  assert.ok(index>=0);
  assert.equal(body.find(r=>r[0]==="beta"&&r[1]==="entry")[index],"Operations");
  assert.equal(body.find(r=>r[0]==="alpha"&&r[1]==="entry")[index],"—");
  for(const format of ["html","json","md"])assert.ok(lib.serializeReport(report,format).includes("Logical domain"));
});
test("one run manifest drives escaped, counted reports and separates checks from requirements",async()=>{
  const {ctx,req,entry,evidence,lib}=await setup();
  const report=lib.projectReport(ctx,evidence);
  req.owner="changed";entry.result.passed=false;
  assert.equal(report.rows[0].owner,"Billing");
  assert.equal(report.rows[0].verdict,"Partially met");
  assert.equal(report.rows[0].assertion,"Met");
  assert.equal(report.counts.services,13);assert.equal(report.counts.modules,37);
  const html=lib.serializeReport(report,"html");
  assert.match(html,/&lt;img/);assert.doesNotMatch(html,/<img|<script/i);
  for(const type of ["html","md","csv","json"]){
    const data=lib.serializeReport(report,type);
    assert.ok(data.includes(report.rows[0].runId));
    assert.ok(data.includes("BILL-01"));
    assert.doesNotMatch(data,/changed/);
  }
  assert.ok(lib.serializeReport(report,"md").includes("alpha / entry"));
  assert.throws(()=>lib.serializeReport({...report,counts:{...report.counts,modules:2}},"md"),/totals/);
  assert.throws(()=>lib.serializeReport({...report,rows:[{...report.rows[0],verdict:"Met"}]},"md"),/verification|claim|manifest/);
});
test("a saved run without an HTTP response cannot establish a failure or an external dependency",async()=>{
 const {ctx,entry,evidence,lib}=await setup();
 Object.assign(entry.result,{passed:false,status:null,reason:"private-transport-detail"});
 const report=lib.projectReport(ctx,evidence);
 assert.equal(report.rows[0].assertion,"Not verified");
 assert.equal(report.rows[0].verdict,"Not verified");
 assert.equal(report.rows[0].status,null);
 assert.equal(report.counts.observations,1);
 for(const type of ["html","md","csv","json"]){
   const data=lib.serializeReport(report,type);
   assert.ok(data.includes(entry.result.runId));
   assert.ok(data.includes("Not verified"));
   assert.doesNotMatch(data,/Blocked by external dependency|private-transport-detail/);
 }
 for(const status of [0,600,"200",undefined,{}]){
   entry.result.status=status;
   assert.throws(()=>lib.projectReport(ctx,evidence),/response evidence/i);
 }
 Object.assign(entry.result,{status:null,passed:true});
 assert.throws(()=>lib.projectReport(ctx,evidence),/response evidence/i);
 Object.assign(entry.result,{status:503,passed:false});
 assert.equal(lib.projectReport(ctx,evidence).rows[0].verdict,"Not met");
});
test("reject stale inputs, missing evidence, repeated IDs and wrong endpoints before report generation",async()=>{
 for(const mutate of [
  ({ctx})=>ctx.a.requirements=[],
  ({ctx,req})=>ctx.a.requirements.push(req),
  ({evidence})=>evidence.clear(),
  ({entry})=>entry.result.source="other",
  ({entry})=>entry.route="GET /api/v1/other",
  ({entry})=>entry.module="stranger",
  ({entry})=>entry.result.runId="missing",
  ({entry})=>entry.stale=true,
  ({req})=>req.rule="unknown",
  ({req})=>req.workflow="removed",
  ({evidence,entry})=>evidence.get("beta").tests.push(entry),
 ]){
  const data=await setup();mutate(data);
  assert.throws(()=>data.lib.projectReport(data.ctx,data.evidence),undefined,String(mutate));
 }
 const {ctx,req,entry,evidence,lib}=await setup();
 entry.result.passed=false;
 assert.equal(lib.projectReport(ctx,evidence).rows[0].verdict,"Not met");
 req.test="";req.operation="list";req.owner="=SUM(1)";
 const planning=lib.projectReport(ctx,new Map());
 assert.equal(planning.rows[0].verdict,"Not verified");
 assert.ok(lib.serializeReport(planning,"csv").includes("'=SUM(1)"));
 req.operation="missing";
 assert.throws(()=>lib.projectReport(ctx,new Map()),/operation/);
});

test("workspace summaries expose grants, transition names and rule IDs without carrying predicates or action values",()=>{
 const {publicBehavior}=require("../gui/workspace-architecture.js");
 const value={actions:["list","create"],basePath:"members",permissions:{read:"members:read",create:"members:add"},
   customActions:{publish:{permission:"members:publish",assign:{code:"PRIVATE_LITERAL"}}},
   transitions:{draft:["accepted"],accepted:[]},
   workflowPolicy:{rules:[{id:"approval",when:{eq:"PRIVATE_LITERAL"}}]}};
 const result=publicBehavior(value);
 assert.deepEqual(result.behavior.permissions,value.permissions);
 assert.deepEqual(result.behavior.customActions,{publish:{permission:"members:publish"}});
 assert.deepEqual(result.behavior.transitions,value.transitions);
 assert.deepEqual(result.behavior.workflowPolicy,{rules:[{id:"approval"}]});
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE_LITERAL/);
 assert.deepEqual(publicBehavior(result.behavior),result);
});
