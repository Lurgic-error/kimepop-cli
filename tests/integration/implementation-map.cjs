// Exercise a reviewed, source-owned extension through the real HTTP service.
// Both folders and the synthetic identities are isolated from developer state.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {createHash,randomBytes,randomUUID}=require("node:crypto");
const {execFileSync}=require("node:child_process");
const setup=require("../workspace-fixture.cjs");
const go=process.env.KIMEPOP_GUI_TEST_GO;
const live=process.env.KP_OPERATIONS_LIVE==="1";
for(const runtime of ["node","go"]) test(runtime+" workspace hooks enforce record access before and after regeneration",{
  skip:!live||runtime==="go"&&!go,timeout:240000,
},async t=>{
  const app=await setup(t,runtime);
  const root=path.join(app.root,"services/catalog");
  const rel=runtime==="go"?"internal/modules/product/hooks.go":"src/modules/product/policies/product.policy.js";
  const policy=path.join(root,rel);
  const code=fs.readFileSync(policy,"utf8");
  const revised=runtime==="go"?code.replace("return true",'return action != "find" || actor["userId"] == "reviewer"'):
    code.replace(/return true; \/\/ kimepop:policy-stub.*/,'return actor?.userId === "reviewer";');
  assert.notEqual(code,revised);
  fs.writeFileSync(policy,revised);
  const sha256=createHash("sha256").update(revised).digest("hex");
  const view=await app.read();
  const {architecture}=await app.request("/architecture",{revision:view.revision});
  const supplier=architecture.services.find(s=>s.name==="catalog");
  const id=randomUUID();
  architecture.relations=[{id, from:supplier.id,to:"external:reviews",kind:"external",contract:"Review policy",version:"1",proposal:true,
    resource:"",field:"",method:"",path:"",permission:"",description:"Proposed only",evidence:""}];
  architecture.requirements.push({id:"Product.1",service:"catalog",module:"product",criteria:"Only reviewers may read one product.",
    owner:"Inventory",rule:"",test:"",workflow:"",operation:"",
    implementation:{kind:"policy",dependency:"relation:"+id,files:[{path:rel,sha256}]}});
  await app.apply(await app.review(view,{operation:"architecture",architecture}));
  const bound=await app.read();
  const detached=structuredClone(architecture);
  detached.relations=[];
  await app.review(bound,{operation:"architecture",architecture:detached},422);
  const environment=require("../../scripts/verify-gui.cjs").testEnvironment(process.env,path.dirname(app.root));
  const env={...environment,AUTH_MODE:"jwt",JWT_SECRET:randomBytes(48).toString("hex"),DB_DRIVER:"sqlite",
    DATABASE_URL:path.join(path.dirname(app.root),"private.db"),APP_ENV:"development",NODE_ENV:"test",LOG_LEVEL:"silent"};
  const cli=runtime==="go"?[go]:[process.execPath,require.resolve("../../bin/cli")];
  const command=(...args)=>execFileSync(cli[0],[...cli.slice(1),...args],{cwd:root,env,stdio:"pipe",timeout:180000});
  if(runtime==="go"){command("migrate","create","initial");command("migrate","apply")}
  else execFileSync(process.execPath,["src/db.js","migrate"],{cwd:root,env,stdio:"pipe"});
  const stateDir=path.join(path.dirname(app.root),"private");
  fs.mkdirSync(stateDir);
  const server=require("../../gui/operation-runtime").runtime({root,stateDir,env:()=>env},()=>{},()=>{});
  t.after(()=>server.stop());
  const call=async(userId,permissions,suffix,body)=>{
    const token=userId?require("jsonwebtoken").sign({userId,permissions},env.JWT_SECRET,{expiresIn:"2m"}):null;
    const result=await fetch(server.origin()+"/api/v1/products"+suffix,{
      method:body?"POST":"GET",redirect:"error",headers:{"content-type":"application/json",...(token&&{authorization:"Bearer "+token})},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});
    const response=await result.json();
    return {code:result.status,data:response.data};
  };
  let record;
  for(let round=0;round<2;round++){
    if(round)command("generate");
    assert.equal(fs.readFileSync(policy,"utf8"),revised);
    const owner=require("../../gui/project")(root,cli);
    const {design}=owner.read();
    await server.start(design,"test",new AbortController().signal,[]);
    if(!round){
      const created=await call("reviewer",["product:create"],"",{name:"Example"});
      assert.equal(created.code,201);
      record=created.data.productId;
      assert.ok(record);
    }
    const url="/"+record;
    const read=await call("reviewer",["product:read"],url);
    assert.equal(read.code,200);
    assert.equal(read.data.name,"Example");
    assert.equal((await call("staff",["product:read"],url)).code,403);
    assert.equal((await call("reviewer",["product:create"],url)).code,403);
    assert.equal((await call(null,[],url)).code,401);
    await server.stop();
    const map=require("../../gui/service-workspace")(app.root).inventory({implementations:true});
    assert.equal(map.implementations[0].status,"matched");
    assert.equal(map.implementations[0].dependency,"relation:"+id);
  }
});
