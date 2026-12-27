const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const setup=require("./workspace-fixture.cjs");
for(const runtime of ["go","node"])test(runtime+" adding a service preserves the project and records its ownership in the reviewed write",async t=>{
 const {root,request,read,review,apply,pick}=await setup(t,runtime);
 const initial=await read();
 const {architecture}=await request("/architecture",{revision:initial.revision});
 architecture.project.name="Fulfilment";
 architecture.services[0].owner="Orders";
 const saved=await apply(await review(initial,{operation:"architecture",architecture}));
 const plan=await review(saved,{operation:"service",runtime,database:"sqlite",port:7789,name:"dispatch",module:"parcel"});
 assert.equal(plan.files.filter(f=>f.path==="project.kimepop.json"&&f.action==="Update").length,1);
 assert.deepEqual((await read()).architecture,architecture);
 const record=path.join(root,"project.kimepop.json");
 const bytes=fs.readFileSync(record);
 fs.appendFileSync(record,"\n");
 await apply(plan,422);
 assert.equal(fs.existsSync(path.join(root,"services","dispatch")),false);
 fs.writeFileSync(record,bytes);
 const next=await review(await read(),{operation:"service",runtime,database:"sqlite",port:7789,name:"dispatch",module:"parcel"});
 const result=await apply(next);
 assert.equal(result.architectureDrift,false);
 assert.deepEqual(result.architecture.project,architecture.project);
 assert.deepEqual(result.architecture.services.slice(0,2),architecture.services);
 const resource=result.architecture.resources.find(r=>r.service==="dispatch");
 assert.equal(resource.name,"parcel");
 assert.ok(resource.fields.name);
 const reopened=await request("/architecture",{revision:result.revision},200,await pick());
 assert.equal(reopened.drift,false);
 assert.deepEqual(result.architecture,reopened.architecture);
});

test("legacy workspace service creation needs a current root to introduce project metadata",async t=>{
 const {root,request,read,review,apply}=await setup(t,"node");
 const initial=await read();
 const {architecture}=await request("/architecture",{revision:initial.revision});
 const spec={operation:"service",runtime:"node",database:"sqlite",port:7802,name:"repairs",module:"product"};
 const file=path.join(root,"project.kimepop.json");
 for(const projectId of ["",crypto.randomUUID(),null]){
    await review(initial,{...spec,projectId},422);
 }
 await review(initial,spec,422);
 const legacy=await review(initial,{...spec,module:"ticket"});
 assert.equal(legacy.files.some(f=>f.path==="project.kimepop.json"),false);
 assert.equal(fs.existsSync(file),false);
 const plan=await review(initial,{...spec,projectId:architecture.project.id});
 assert.ok(plan.files.some(f=>f.path==="project.kimepop.json"&&f.action==="Add"));
 assert.equal(fs.existsSync(file),false);
 const saved=await apply(plan);
 assert.deepEqual(saved.architecture.project,architecture.project);
 const items=saved.architecture.resources.filter(r=>r.name==="product");
 assert.deepEqual(items.map(m=>m.service).sort(),["catalog","repairs"]);
 assert.notEqual(items[0].id,items[1].id);
 assert.equal(saved.architectureDrift,false);
 // IAM grants are still based on the module name. A shared issuer must
 // reject the ambiguity, even after both scoped resources have been saved.
 await review(saved,{operation:"standalone",runtime:"node",database:"sqlite",port:7803},422);
 await review(saved,{operation:"embedded",name:"vendors"},422);
 assert.deepEqual((await read()).architecture,saved.architecture);
});
test("a project identity cannot bypass shared permission names",async t=>{
 const {read,review,request}=await setup(t,"node","embedded");
 const view=await read();
 const {architecture}=await request("/architecture",{revision:view.revision});
 await review(view,{operation:"service",runtime:"node",database:"sqlite",port:7802,name:"repairs",module:"product",projectId:architecture.project.id},422);
 assert.equal((await read()).revision,view.revision);
});
