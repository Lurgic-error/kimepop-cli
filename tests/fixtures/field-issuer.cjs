// Two disposable Node services. The issuer is generated from the same
// export reviewed by the existing-project GUI. Its database is independent.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const {randomBytes,randomUUID} = require("node:crypto");
const {execFileSync} = require("node:child_process");
const generate = require("../../gui/generate");
const admin = require("../../gui/admin");
const project = require("../../gui/project");
const {runtime} = require("../../gui/operation-runtime");

module.exports = async function exercise(fixture,{read,write}) {
  const {root,env,run,workspace,server,start,after}=fixture;
  const cwd=path.dirname(root);
  const owner={email:"owner@example.test",password:randomBytes(25).toString("hex")};
  const member={email:"staff@example.test",password:randomBytes(25).toString("hex")};
  const editor={email:"editor@example.test",password:randomBytes(25).toString("hex")};
  Object.assign(env,{JWT_ISSUER:"urn:fixture:issuer",JWT_AUDIENCE:"urn:fixture:claims",TENANT_ID:"local",SERVICE_PURPOSE:"claims"});
  const issued=workspace.issuer(workspace.read().revision,"node","sqlite");
  run("migrate","create","baseline");
  run("migrate","apply");
  function connect(ctx,service) {
    const handle=admin({...ctx,origin:service.origin,bindIssuer:service.bindIssuer});
    after(()=>handle.close());
    const act=(action,data)=>handle({revision:ctx.read().revision,action,id:randomUUID(),confirmed:true,...data});
    const call=(route,body)=>act("call",{route,body});
    return {act,call};
  }
  await generate(issued.design, AbortSignal.timeout(120000), issued.permissions,async dir=>{
    const copy=path.join(cwd,"identity");
    fs.cpSync(dir,copy,{recursive:true});
    const config={...env,DATABASE_URL:path.join(cwd,"identity.db"),KIMEPOP_ACCOUNT_POLICY:JSON.stringify({sessionLimit:10})};
    execFileSync(process.execPath,["src/db.js","migrate"],{cwd:copy,env:config,stdio:"pipe"});
    const identity=project(copy,[process.execPath,require.resolve("../../bin/cli")]);
    after(()=>identity.console.close());
    const ctx={root:copy,stateDir:path.join(cwd,"identity-state"),read:identity.read,env:()=>config};
    fs.mkdirSync(ctx.stateDir);
    const service=runtime(ctx,()=>{},()=>{});
    after(()=>service.stop());
    const issuer=connect(ctx,service);
    assert.equal((await issuer.act("seed",owner)).status,201,"seed standalone issuer");
    const {design,revision}=identity.read();
    await service.start(design,revision,new AbortController().signal,[]);
    assert.equal((await issuer.act("login",owner)).status,200);
    const grants=(await issuer.act("describe")).grants;
    assert.ok(grants.includes(read)&&grants.includes(write),"installed field grant inventory");
    for(const [name,user,grant] of [["reader",member,read],["editor",editor,write]]){
      const role=await issuer.call("POST /api/v1/roles",{name,permissions:["claim:create","claim:read","claim:update",grant]});
      assert.equal(role.status,201,"save "+name+" role");
      const saved=(await issuer.call("GET /api/v1/roles")).body.data.find(r=>r.name===name);
      assert.ok(saved.permissions.includes(grant),"persisted "+name+" grant");
      assert.equal((await issuer.call("POST /api/v1/users",{...user,fullName:"Local "+name,roles:[name]})).status,201,"assign "+name+" role");
    }
    await assert.rejects(issuer.call("POST /api/v1/roles",{name:"broadened",permissions:["claim:*"]}),/explicit grants/);
    assert.equal((await issuer.act("logout")).status,200);
    await start();
    const consumer=connect({root,stateDir:path.join(cwd,"runtime"),read:workspace.read,env:()=>env},server);
    const catalogue=path.join(copy,".kimepop","consumer-permissions.json");
    const approved=fs.readFileSync(catalogue);
    fs.writeFileSync(catalogue,JSON.stringify(JSON.parse(approved).filter(grant=>grant!==write)));
    assert.equal((await consumer.act("describe")).issuers.length,0,"reject a directory missing one field grant");
    fs.writeFileSync(catalogue,approved);
    const choices=(await consumer.act("describe")).issuers;
    assert.equal(choices.length,1,"link the matching issuer");
    assert.equal((await consumer.act("link",{issuer:choices[0].id})).status,200);
    const body={title:"Local request",account:randomBytes(10).toString("hex")};
    assert.equal((await consumer.act("login",member)).status,200);
    const rejected=await consumer.call("POST /api/v1/claims",body);
    assert.equal(rejected.status,403,"a reader cannot supply the protected value");
    assert.equal((await consumer.call("GET /api/v1/claims")).body.data.length,0);
    assert.equal((await consumer.act("logout")).status,200);
    assert.equal((await consumer.act("login",editor)).status,200);
    const accepted=await consumer.call("POST /api/v1/claims",body);
    assert.equal(accepted.status,201,"an editor with the named grant can create");
    const rows=(await consumer.call("GET /api/v1/claims")).body.data;
    assert.equal(rows.length,1);
    assert.ok(!Object.hasOwn(rows[0],"account"));
    for(const response of [rejected,accepted,rows,await consumer.act("activity"),await issuer.act("activity")])
      assert.ok(!JSON.stringify(response).includes(body.account),"private echo");
  });
};
