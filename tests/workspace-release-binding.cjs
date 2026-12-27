const test=require("node:test");
const assert=require("node:assert/strict");
const linked=require("./workspace-links-fixture.cjs");

test("Reviewed release handoffs retain the exact environment across tabs and keep ordinary entries separate", {timeout:180000},async t=>{
 const app=await linked(t,"node");
 const {revision,selectionScope,profiles}=await app.call("read");
 const name="orders";
 const open=async environment=>{
   const scope={revision,selectionScope,selection:[name],environment,version:profiles[environment].version};
   const {id}=await app.call("releaseSelection",scope);
   return (await app.call("openRelease",{...scope,id,name,page:"releases"})).session;
 };
 const staging=await open("staging");
 const production=await open("production");
 const normal=(await app.request("/service",{name,revision})).session;
 assert.equal(new Set([staging,production,normal]).size,3);
 for(const [session,expected] of [[staging,"staging"],[production,"production"],[normal,undefined]]){
    const project=await app.request("/project",{},200,session);
    assert.equal(project.design.name,name);
    assert.equal(project.workspaceTarget,expected);
    if(expected)for(const workspaceTarget of [undefined,expected==="production"?"staging":"production"]){
      for(const action of ["prepareApproval","planRelease"]){
        await app.request("/operations",{action,revision:project.revision,workspaceTarget},409,session);
      }
    }
 }
});
