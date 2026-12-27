const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { generate } = require("../fixtures/workflow-service.cjs");
const { host, privateHome } = require("../fixtures/source-history.cjs");
const { sourceFiles } = require("../../gui/project");

for (const runtime of ["go","node"]) {
  test(runtime + " runs the reviewed copy after the builder closes and keeps its own data", {
    timeout: 300000, skip: runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
  }, async t => {
    const { root, env } = await generate(t, runtime, mod => {
      mod.statuses = [];
      mod.behavior = {};
      mod.fields = [{ name:"quantity", type:"integer", required:true }];
    });
    const parent = path.dirname(root);
    privateHome(t, parent);
    const destination = path.join(parent,"copies");
    fs.mkdirSync(destination);
    // Supply a project-owned access rule BEFORE review. No managed file or
    // output copy is edited. Both identities have identical route permissions.
    const go = runtime === "go";
    const policy = go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js";
    const file = path.join(root,policy);
    const originalPolicy = fs.readFileSync(file,"utf8");
    const authored = go
      ? originalPolicy.replace("return true", 'return actor["userId"] == "reviewer"')
      : originalPolicy.replace(/return true; \/\/ kimepop:policy-stub[^\n]*/, 'return actor?.userId === "reviewer";');
    assert.notEqual(authored,originalPolicy);
    fs.writeFileSync(file,authored);
    const previous = sourceFiles(root);
    const builder = await host(root, async () => destination);
    let copy, design;
    try {
      const original = await builder.request("/project");
      design = original.design;
      const { field } = await import("../../gui/web/design.mjs");
      design.modules[0].fields.push(field("reason","string",true));
      const plan = await builder.request("/review", { task:"generate", revision:original.revision, design });
      assert.equal(plan.copyAvailable, true);
      assert.ok(plan.files.length > 1);
      const result = await builder.request("/apply/copy", {id:plan.id});
      assert.equal(result.state,"copied");
      assert.equal(result.folder,"Kimepop-" + plan.id + "/source");
      copy = path.join(destination, result.folder);
    } finally {
      await builder.close();
    }
    assert.deepEqual(sourceFiles(root), previous);
    assert.equal(fs.readFileSync(path.join(copy,policy),"utf8"),authored);
    const run = (exe,...args) => execFileSync(exe,args,{ cwd:copy,env,stdio:"pipe",timeout:120000 });
    if (runtime === "go") {
      run(process.env.KIMEPOP_GUI_TEST_GO,"migrate","create","initial");
      run(process.env.KIMEPOP_GUI_TEST_GO,"migrate","apply");
    } else run(process.execPath,"src/db.js","migrate");
    const stateDir = path.join(parent,"runtime");
    fs.mkdirSync(stateDir);
    const server = require("../../gui/operation-runtime").runtime(
      { root:copy, stateDir, env:()=>env }, () => {}, () => {},
    );
    t.after(() => server.stop());
    const start = () => server.start(design,"test",new AbortController().signal,[]);
    await start();
    async function call(status, body, permissions=["claim:*"], userId="reviewer", suffix="") {
      const token = require("jsonwebtoken").sign({userId,permissions},env.JWT_SECRET,{expiresIn:"1m"});
      const res = await fetch(server.origin()+"/api/v1/claims"+suffix, {
        method:body ? "POST" : "GET", redirect:"error", signal:AbortSignal.timeout(15000),
        headers:{authorization:"Bearer "+token,"content-type":"application/json"},
        body:JSON.stringify(body),
      });
      assert.equal(res.status,status);
      return (await res.json()).data;
    }
    await call(403,undefined,["claim:create"]);
    await call(400,{quantity:7});
    await call(201,{quantity:7,reason:"reviewed"});
    await server.stop();
    await start();
    const rows = await call(200);
    assert.equal(rows.length,1);
    assert.ok(rows[0].claimId);
    await call(403,undefined,["claim:*"],"restricted","/"+rows[0].claimId);
    assert.deepEqual(rows.map(({quantity,reason})=>[quantity,reason]),[[7,"reviewed"]]);
    assert.deepEqual(sourceFiles(root), previous);
  });
}

