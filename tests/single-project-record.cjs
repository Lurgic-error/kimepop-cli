
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const fixture=require("./fixtures/project-record.cjs");

for(const runtime of ["go","node"])for(const iam of [false,true]){
 test(runtime+" single-service project keeps its catalogue, identities and source revision"+(iam?" with embedded IAM":""),async t=>{
   const {a,open,send,post,stored,file,root,readDesign,architectureFor}=await fixture(t,runtime,iam);
   const state=await open();
   assert.ok(state.design.architecture,"Single-service project record is unavailable after extraction.");
   assert.deepEqual(state.design.architecture,a);
   const model=readDesign(JSON.stringify(state.design));
   const review=design=>post("/review",{revision:state.revision,design});
   for(const tamper of [
      m=>m.architecture.project.id=randomUUID(),
      m=>m.architecture.services[0].id=randomUUID(),
      m=>m.architecture.resources[0].id=randomUUID(),
      m=>m.architecture.resources[0].fields.name="freplace",
      m=>delete m.architecture,
   ]){
     const bad=structuredClone(model);tamper(bad);
     const response=await review(bad);
     assert.ok(!response.ok,"Source ownership or identity silently changed");
   }
   model.architecture.project.name="Updated distribution";
   model.architecture.services[0].label="Stock service";
   model.architecture.requirements[0].owner="Operations";
   model.modules.find(m=>m.name==="product").fields.push({name:"displayCode",type:"string",required:false,array:false,arg:""});
   model.architecture=architectureFor(model);
   const changes=await send("/review",{revision:state.revision,design:model});
   assert.ok(changes.files.some(f=>f.path==="project.kimepop.json"&&f.action==="Update"));
   assert.deepEqual(stored(),a);
   const applied=await send("/apply",{id:changes.id});
   assert.notEqual(applied.revision,state.revision);
   assert.deepEqual(stored(),model.architecture);
   assert.deepEqual((await open()).design.architecture,model.architecture);
   assert.equal((await post("/review",{revision:state.revision,design:model})).ok,false);
   const backup=path.join(root,".kimepop",".gui-backups",changes.id);
   assert.ok(fs.existsSync(backup));
   const current=await send("/project");
   assert.deepEqual(current.design.architecture,model.architecture);
   assert.equal(current.design.modules.filter(m=>m.domain==="iam").length,iam?3:0);
   if(!iam){
     const safe=fs.readFileSync(file);
     fs.writeFileSync(file,JSON.stringify({...stored(),privateKey:"SYNTHETIC_VALUE"}));
     const invalid=await post("/project");
     assert.ok(!invalid.ok);assert.doesNotMatch(await invalid.text(),/SYNTHETIC_VALUE/);
     fs.writeFileSync(file,safe);
     fs.unlinkSync(file);
     const old=await open();
     assert.equal(old.design.architecture,undefined);
     old.design.architecture=architectureFor(old.design);
     const addition=await send("/review",{revision:old.revision,design:old.design});
     assert.ok(addition.files.some(f=>f.path==="project.kimepop.json"&&f.action==="Add"));
     assert.ok(!fs.existsSync(file));
     await send("/apply",{id:addition.id});
     assert.deepEqual(stored(),old.design.architecture);
   }
 });
}
