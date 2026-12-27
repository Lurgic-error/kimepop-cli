// Local generated APIs. All signing material, claims and databases are synthetic.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { service, generate } = require("./fixtures/workflow-service.cjs");

const requested = "application/problem+json";
const route = "/api/v1/claims";
const marker = "synthetic-query-detail";
const basic = mod=>{
  mod.fields = [{name:"name",type:"string",required:true},{name:"quantity",type:"integer"}];
  mod.statuses = [];
  mod.behavior = {};
};

function checkProblem(result,status,code,fields=[]) {
  assert.equal(result.status,status,"HTTP status for "+code);
  assert.equal(result.type,requested,"content type for "+code);
  assert.match(result.vary,/(?:^|,\s*)accept(?:,|$)/i);
  assert.ok(!result.raw.includes(marker),"No request values may become error copy.");
  const body = JSON.parse(result.raw);
  assert.deepEqual(Object.keys(body).sort(),["code","detail","fields","status","title","type"]);
  assert.equal(body.type,"about:blank");
  assert.equal(body.status,status);
  assert.equal(body.code,code);
  assert.equal(body.title,require("node:http").STATUS_CODES[status]);
  assert.ok(typeof body.detail==="string" && body.detail.length>0);
  assert.deepEqual(body.fields,fields);
}

function caller(server,env) {
  return async ({method="GET",accept=requested,permissions,body,key,url=route}={})=>{
    const headers = { accept, connection:"close", "content-type":"application/json" };
    if (key) headers["idempotency-key"] = key;
    if (permissions) {
      const jwt = require("jsonwebtoken").sign({userId:"demo",permissions},env.JWT_SECRET,{expiresIn:"2m"});
      headers.authorization="Bearer "+jwt;
    }
    const res = await fetch(server.origin()+url, { method,headers,body,signal:AbortSignal.timeout(12000),redirect:"error" });
    return {status:res.status,type:res.headers.get("content-type")?.split(";")[0],
      vary:res.headers.get("vary") || "", raw:await res.text()};
  };
}

test("Node problem responses omit driver messages, unrecognized fields and non-public values", async t=>{
  const express = require("express");
  const profile = require("../templates/core/utils/problemDetails");
  const app = express();
  const models = { Claim:{schema:{$kimepopIntegration:{
    module:"claim",read:["reference","viewOnly"],write:["reference","writeOnly"],
  }}}};
  const api = profile("/api/v1",{models});
  app.locals.modules = {claim:{basePath:"claims"}};
  app.use(api.respond);
  app.use(route,(req,res)=>{
    req.user={userId:"fixture"};
    res.status(Number(req.query.status)).json({success:false,message:marker,error:{
      code:"VALIDATION_ERROR",details:["reference","reference",marker,"viewOnly","writeOnly",{unsafe:marker}],
    }});
  });
  const listener = app.listen(0,"127.0.0.1");
  t.after(()=>listener.close());
  await require("node:events").once(listener,"listening");
  const call = caller({origin:()=>"http://127.0.0.1:"+listener.address().port});
  for(const [status,code] of [[400,"VALIDATION_ERROR"],[403,"AUTHORIZATION_ERROR"],
    [409,"CONFLICT"],[429,"RATE_LIMITED"],[500,"SYSTEM_ERROR"]]) {
    checkProblem(await call({url:route+"?status="+status}),status,code,status===400?["/reference"]:[]);
  }
  const response = await call({url:route+"?status=400",accept:"application/json"});
  assert.equal(JSON.parse(response.raw).message,marker,"authored legacy response was rewritten");
});

test("Node keeps the stock router fallback and confines the format to the selected API prefix", async t=>{
  const express = require("express");
  const profile = require("../templates/core/utils/problemDetails");
  for (const prefix of [undefined,"/catalog/v2"]) {
    const base = prefix || "/api/v1";
    const app = express();
    const models = { old:{schema:{$kimepopIntegration:{module:{},read:[],write:[]}}} };
    app.use(profile(prefix,{models}).respond);
    app.use((req,res)=>{
      req.user={userId:"fixture"};
      res.status(400).json({success:false,error:{code:"VALIDATION_ERROR",details:[marker]}});
    });
    app.use((_error,_req,res,_next)=>res.status(500).end());
    const listener = app.listen(0,"127.0.0.1");
    t.after(()=>listener.close());
    await require("node:events").once(listener,"listening");
    const call = caller({origin:()=>"http://127.0.0.1:"+listener.address().port});
    checkProblem(await call({url:base+"/claims"}),400,"VALIDATION_ERROR");
    for (const url of ["/health","/docs",base+"-other/claims"]) {
      const other = await call({url});
      assert.equal(other.type,"application/json");
      assert.equal(JSON.parse(other.raw).success,false);
    }
  }
});

async function checkAPI(call, key) {
  const write = {method:"POST",permissions:["claim:create"]};
  for(const accept of ["*/*","application/json","application/problem+json;q=0","application/problem+jsonx",
    "application/json, application/problem+json;q=0.5","application/problem+json;q=1.1",
    'text/plain; note="none,application/problem+json,here"']) {
    const legacy = await call({accept});
    assert.equal(legacy.status,401);
    assert.equal(legacy.type,"application/json");
    const body=JSON.parse(legacy.raw);
    assert.equal(body.success,false);
    assert.equal(body.error.code,"AUTHENTICATION_ERROR");
    assert.equal(typeof body.message,"string");
  }
  for(const accept of [requested,"APPLICATION/PROBLEM+JSON",requested+"; q=0.8, application/json;q=0.2"]) {
    checkProblem(await call({accept}),401,"AUTHENTICATION_ERROR");
  }
  checkProblem(await call({permissions:["claim:create"]}),403,"AUTHORIZATION_ERROR");
  checkProblem(await call({...write,body:"{}"}),400,"VALIDATION_ERROR",["/name"]);
  checkProblem(await call({...write,body:'{"name":"'+marker+'"'}),400,"VALIDATION_ERROR");
  checkProblem(await call({url:"/api/v1/unknown?value="+marker}),404,"NOT_FOUND");
  const head = await call({method:"HEAD"});
  assert.equal(head.status,401);
  assert.equal(head.type,requested);
  assert.equal(head.raw,"");
  const item = {...write,body:JSON.stringify({name:"demo",quantity:0}),key,
    ...(key && {permissions:["claim:create","claim:read"]})};
  const create = await call(item);
  assert.equal(create.status,201);
  assert.equal(create.type,"application/json");
  assert.equal(JSON.parse(create.raw).data.quantity,0);
  if (key) {
    // Replaying a receipt requires the same creator to have current read
    // and create access. Requesting a different error format cannot grant either.
    checkProblem(await call({...item,permissions:["claim:create"]}),403,"AUTHORIZATION_ERROR");
    checkProblem(await call({...item,permissions:["claim:read"]}),403,"AUTHORIZATION_ERROR");
    const replay = await call({...item,accept:"application/json"});
    assert.equal(replay.status,201);
    assert.ok(JSON.parse(replay.raw).data.claimId === JSON.parse(create.raw).data.claimId);
    const changed = {...item,body:JSON.stringify({name:marker,quantity:1})};
    checkProblem(await call(changed),409,"CONFLICT");
    const legacy = await call({...changed,accept:"application/json"});
    assert.equal(legacy.status,409);
    assert.equal(JSON.parse(legacy.raw).error.code,"CONFLICT");
  }
  const list = await call({permissions:["claim:read"]});
  assert.equal(list.status,200);
  assert.equal(list.type,"application/json");
  assert.ok(JSON.parse(list.raw).data.some(row=>row.name==="demo"));
}

for (const runtime of ["go","node"]) test(runtime+" negotiates problem details on fresh and upgraded SQLite services", {
  skip:process.env.KP_OPERATIONS_LIVE!=="1", timeout:240000,
}, async t=>{
  const {root,env,server,design,run} = await service(t,runtime,mod=>{
    basic(mod);
    mod.behavior.idempotencySeconds = 900;
  });
  const call = caller(server,env);
  await checkAPI(call, "initial-key");
  await server.stop();
  const authored = path.join(root,runtime==="go"?"local_note.go":"src/local-note.js");
  const source = runtime==="go"?"package main\n\n// Project-owned note.\n":"// Project-owned note.\n";
  fs.writeFileSync(authored,source);
  const name = runtime==="go"?"internal/core/rest.go":"src/app.js";
  const file = path.join(root,name);
  const current = fs.readFileSync(file,"utf8");
  if (runtime==="node") {
    // Exact previous generated app, before the negotiation middleware.
    const earlier = current.replace(/^  .*problemDetails.*\n/gm,"");
    assert.notEqual(earlier,current);
    fs.writeFileSync(file,earlier);
    fs.rmSync(path.join(root,"src/core/utils/problemDetails.js"));
  } else {
    // The CLI owns this file. Upgrading an incomplete runtime restores it.
    fs.rmSync(file);
  }
  const preview = run("upgrade","--dry-run").toString();
  assert.ok(preview.includes(name),"preview should list "+name);
  if (runtime==="node") assert.ok(!fs.existsSync(path.join(root,"src/core/utils/problemDetails.js")));
  else assert.ok(!fs.existsSync(file));
  run("upgrade","--allow-dirty");
  run("generate");
  assert.equal(fs.readFileSync(authored,"utf8"),source);
  assert.equal(fs.readFileSync(file,"utf8"),current);
  await server.start(design,"upgraded",new AbortController().signal,[]);
  await checkAPI(call, "upgraded-key");
  const listed = JSON.parse((await call({permissions:["claim:read"]})).raw).data;
  assert.equal(listed.length,2,"one accepted create before and after the restart");
});

test("go upgrades an earlier CLI project and keeps its authored files and data", {
  skip:process.env.KP_OPERATIONS_LIVE!=="1" || !process.env.KIMEPOP_TEST_PRIOR_GO, timeout:240000,
},async t=>{
  const current = process.env.KIMEPOP_GUI_TEST_GO;
  let fixture;
  try {
    process.env.KIMEPOP_GUI_TEST_GO = process.env.KIMEPOP_TEST_PRIOR_GO;
    fixture = await service(t,"go",basic);
  } finally {
    process.env.KIMEPOP_GUI_TEST_GO = current;
  }
  const {root,env,server,design} = fixture;
  const call = caller(server,env);
  assert.equal((await call({method:"POST",permissions:["claim:create"],body:JSON.stringify({name:"prior",quantity:0})})).status,201);
  await server.stop();
  const authored = path.join(root,"local_note.go"), source = "package main\n\n// Project-owned note.\n";
  fs.writeFileSync(authored,source);
  const file = path.join(root,"internal/core/rest.go"), previous = fs.readFileSync(file,"utf8");
  const run = (...args)=>require("node:child_process").execFileSync(current,args,{cwd:root,env,stdio:"pipe"}).toString();
  assert.ok(run("upgrade","--dry-run").includes("internal/core/rest.go"));
  assert.equal(fs.readFileSync(file,"utf8"),previous);
  run("upgrade","--allow-dirty");
  run("generate");
  run("doctor");
  assert.equal(fs.readFileSync(authored,"utf8"),source);
  assert.ok(fs.readFileSync(file,"utf8")!==previous);
  await server.start(design,"upgraded",new AbortController().signal,[]);
  await checkAPI(call);
  const listed = JSON.parse((await call({permissions:["claim:read"]})).raw).data;
  assert.deepEqual(listed.map(row=>row.name).sort(),["demo","prior"]);
});

test("custom Node startup stays authored and receives an actionable problem middleware upgrade note", async t=>{
  const {root,run} = await generate(t,"node",basic);
  const file = path.join(root,"src/app.js");
  const custom = fs.readFileSync(file,"utf8").replace(/^  .*problemDetails.*\n/gm,"")+"\n// Project-owned middleware\n";
  fs.writeFileSync(file,custom);
  for(const opt of ["--dry-run","--allow-dirty"]) {
    const report = run("upgrade",opt).toString();
    assert.equal(fs.readFileSync(file,"utf8"),custom);
    assert.match(report,/manual.*problemDetails.*parser/i);
  }
});
