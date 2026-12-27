const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { generate, service } = require("./fixtures/workflow-service.cjs");
const { row, applyTerms } = require("./fixtures/rate-formulas.cjs");
const live = process.env.KP_OPERATIONS_LIVE === "1";

// Source-only checks use a driver declaration without opening a network
// connection. The separate SQLite cases below exercise real persistence.
for (const runtime of ["go","node"]) test(runtime + " rate source survives PostgreSQL, MySQL and MongoDB project review", {
  skip:!live || runtime==="go" && !process.env.KIMEPOP_GUI_TEST_GO, timeout:240000,
}, async t=>{
  for (const driver of ["postgres","mysql","mongodb"]) {
    const {workspace}=await generate(t,runtime,m=>applyTerms(m,{reconcile:false}),{driver,uri:()=>""});
    const current=workspace.read();
    const fee=current.design.modules[0].behavior.computed.fee;
    assert.equal(fee.op,"tierCharge");
    assert.equal(fee.args.length,3);
    assert.equal(fee.rate.tolerance,undefined);
    fee.version=2;
    fee.rate.bands[0].bps=700;
    const preview=await workspace.review(current.revision,current.design);
    assert.equal(workspace.read().design.modules[0].behavior.computed.fee.version,1);
    workspace.apply(preview.id);
    assert.deepEqual(workspace.read().design.modules[0].behavior.computed.fee,fee);
    t.diagnostic(driver + " source round trip only, no network connection");
  }
});

for (const runtime of ["go", "node"]) test(runtime + " monetary examples use a fictional 750 bps charge and independent count share", {
  skip: !live || runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO, timeout: 240000,
}, async t => {
  const api = await service(t, runtime, m => {
    applyTerms(m, { rounding: "halfUp" });
    const { computed } = m.behavior;
    computed.fee.rate.bands = [{ from: "0", bps: 750 }];
    m.fields.push({ ...m.fields.find(f => f.name === "fee"), name: "evenFee" });
    computed.evenFee = { ...structuredClone(computed.fee), rounding: "halfEven" };
  });
  t.after(() => api.workspace.console.close());
  const post = (patch) => api.request("fixture", "POST", "", {
    ...row, quantity: 17, workers: 40, cost: "19.99", declared: "1.50", ...patch,
  });
  // 17/40 of 10,000 is 4,250. At 750 bps, 19.99 yields 1.49925.
  const sample = await post();
  assert.equal(sample.code, 201);
  const read = await api.request("fixture", "GET", "/" + sample.data.claimId);
  assert.equal(read.code, 200);
  assert.deepEqual([read.data.portion, read.data.fee, read.data.evenFee], ["4250.00", "1.50", "1.50"]);
  // 0.60 at 750 bps is exactly 0.045, halfway between 0.04 and 0.05.
  const midpoint = await post({ cost: "0.60", declared: "0.05" });
  assert.equal(midpoint.code, 201);
  assert.deepEqual([midpoint.data.fee, midpoint.data.evenFee], ["0.05", "0.04"]);
  for (const patch of [{ currency: "EUR" }, { measure: "hour" }, { declared: "1.52" }, { quantity: 41 }, { workers: 0 }])
    assert.equal((await post(patch)).code, 400);
  assert.equal((await api.request("fixture", "GET")).data.length, 2);
});

// Only the stopped, synthetic service created below can supply this database.
// Simulate a stale result with intact terms, never fabricate provenance.
function checkRepair(runtime, root, env, run, id) {
  assert.equal(path.dirname(env.DATABASE_URL),path.dirname(root));
  const go = runtime === "go";
  const table=go ? "kp_records" : "kp_documents";
  const field=go ? "data" : "payload";
  const db = () => new (require("node:sqlite").DatabaseSync)(env.DATABASE_URL);
  const read = (change) => {
    const file = db();
    try {
      const query = " WHERE json_extract("+field+", '$.claimId') = ?";
      const items = file.prepare("SELECT "+field+" AS json FROM "+table+query).all(id);
      assert.equal(items.length,1);
      const record=JSON.parse(items[0].json);
      if (change) {
        change(record);
        assert.equal(file.prepare("UPDATE "+table+" SET "+field+" = ?"+query)
          .run(JSON.stringify(record),id).changes,1);
      }
      return record;
    } finally { file.close(); }
  };
  const before=read();
  const preview=(...args) => JSON.parse(run("migrate-fields","claim","--recalculate","--json",...args));
  const first=preview();
  assert.equal(first.issues?.length || 0,0);
  assert.equal(first.changes,0);
  read(record=>record.fee="0.01");
  const plan=preview();
  assert.equal(plan.changes,1);
  assert.equal(plan.rows.length,1);
  assert.equal(plan.rows[0].field,"fee");
  assert.equal(plan.rows[0].value,"0.70");
  assert.equal(plan.rows[0].reason,"Formula v1");
  assert.ok(!JSON.stringify(plan).includes("14.00"));
  assert.equal(read().fee,"0.01");
  env.KIMEPOP_MIGRATION_ACTOR="synthetic-pricing-reviewer";
  assert.equal(preview("--approve",plan.approval).applied,1);
  assert.throws(()=>preview("--approve",plan.approval));
  const fixed=read();
  assert.equal(fixed.fee,before.fee);
  assert.equal(fixed.version,before.version+1);
  assert.equal(fixed.createdAt,before.createdAt);
  assert.deepEqual(fixed.metadata.calculations.fee,before.metadata.calculations.fee);
  assert.equal(preview().changes,0);
  read(record=>delete record.metadata.calculations.fee.ratePolicy);
  const unsupported=preview();
  assert.ok(!unsupported.approval);
  assert.ok(unsupported.issues.length);
}

for (const runtime of ["go","node"]) test(runtime + " generated rates use one rounding step, enforce terms and validate count shares on SQLite", {
  skip:!live || runtime==="go" && !process.env.KIMEPOP_GUI_TEST_GO, timeout:300000,
}, async t=>{
  const { request, server, workspace, run, env, root } = await service(t,runtime,m=>applyTerms(m));
  const post = (patch={},grants) => request("fixture","POST","",{...row,...patch},grants);
  const first = await post();
  let expectedRecords=5;
  assert.equal(first.code,201);
  assert.equal(first.data.fee,"0.50");
  assert.equal(first.data.portion,"1666.67");
  const numericText=await post({quantity:"1", workers:" 6 "});
  assert.equal(numericText.code,201,"normal decimal count text follows the existing number contract");
  assert.deepEqual([numericText.data.quantity,numericText.data.workers,numericText.data.portion],[1,6,"1666.67"]);
  for (const quantity of [true,false,null,[],[1],""," ","1.2","0x01",Number.MAX_SAFE_INTEGER+1]) {
    assert.equal((await post({quantity})).code,400,"reject coerced counts");
  }
  assert.equal((await post({workers:Number.MAX_SAFE_INTEGER+1})).code,400);
  assert.equal(first.data.createdAt,first.data.metadata.calculations.fee.pricedAt);
  for (const extra of [{}, {metadata:{},fee:"10.00"}]) {
    const attempted = await post({createdAt:"1999-01-01T00:00:00Z",...extra});
    if (attempted.code === 201) {
      expectedRecords++;
      assert.ok(Date.parse(attempted.data.createdAt) >= Date.parse("2023-01-01T00:00:00Z"));
      assert.equal(attempted.data.createdAt,attempted.data.metadata.calculations.fee.pricedAt);
      assert.equal(attempted.data.fee,"0.50");
    } else assert.equal(attempted.code,400);
  }
  assert.equal((await post({cost:"19.99",declared:"1.00"})).data.fee,"1.00");
  assert.equal((await post({cost:"20.00",declared:"1.49",quantity:6})).data.fee,"1.50");
  const zero = await post({cost:"0.00",declared:"0.01",quantity:0});
  assert.equal(zero.code,201);
  assert.deepEqual([zero.data.fee,zero.data.portion],["0.00","0.00"]);
  assert.equal((await post({},["claim:read"])).code,403);
  for (const change of [{cost:"-1.00"},{declared:"0.48"},{declared:"0.52"},{declared:"-0.01"},
    {currency:"EUR"},{measure:"hour"},{quantity:7},{quantity:-1},{quantity:1.5},{workers:0},{workers:-1}]) {
    assert.equal((await post(change)).code,400,"invalid "+Object.keys(change)[0]);
  }
  const record = "/"+first.data.claimId;
  for(const value of [true,""," ","0x02","1.5",null,[],[1],Number.MAX_SAFE_INTEGER+1])
    assert.equal((await request("fixture","PATCH",record,{workers:value})).code,400);
  assert.equal((await request("fixture","PATCH",record,{declared:"0.52"})).code,400);
  const before = (await request("fixture","GET",record)).data;
  assert.deepEqual([before.version,before.fee],[1,"0.50"]);
  const changed = await request("fixture","PATCH",record,{cost:"12.00",declared:"0.60"});
  assert.equal(changed.code,200);
  assert.equal(changed.data.fee,"0.60");
  const list = await request("fixture","GET","");
  assert.equal(list.code,200);
  assert.equal(list.data.length,expectedRecords);
  assert.equal((await request("fixture","GET",record,undefined,["claim:create"])).code,403);
  await server.stop();
  const existing=workspace.read();
  const formula=existing.design.modules[0].behavior.computed.fee;
  assert.equal(formula.rate.tolerance,"0.01");
  assert.equal(formula.args[3],"declared");
  formula.rate.bands[0].bps=1000;
  await assert.rejects(workspace.review(existing.revision,existing.design),/version/i);
  formula.version=2;
  const preview=await workspace.review(existing.revision,existing.design);
  workspace.apply(preview.id);
  const current=workspace.read().design;
  assert.equal(current.modules[0].behavior.computed.fee.version,2);
  const delta=run("migrate","diff").toString().trim();
  if (delta && !/no (changes|difference|schema)/i.test(delta)) {
    run("migrate","create","new-fee");
    run("migrate","apply");
  }
  await server.start(current,"test",new AbortController().signal,[]);
  assert.equal((await request("fixture","GET",record)).data.fee,"0.60");
  const prior = await request("fixture","PATCH",record,{cost:"14.00",declared:"0.70"});
  assert.equal(prior.code,200);
  assert.equal(prior.data.fee,"0.70");
  assert.equal((await post({cost:"14.00",declared:"0.70"})).code,400);
  assert.equal((await post({cost:"14.00",declared:"1.40"})).data.fee,"1.40");
  t.diagnostic("Real request validation, grant checks, persisted v1 pricing, v2 source review, restart and repricing on new records");
  await server.stop();
  checkRepair(runtime,root,env,run,first.data.claimId);
  t.diagnostic("Reviewed one synthetic stale result using its recorded v1 terms. Replayed approval and missing terms blocked.");
});

test("node generated rate fixtures and authored lifecycle cases run with the real field rules", {
  skip: !live, timeout: 180000,
}, async t => {
  const { root, env } = await generate(t,"node",m=>applyTerms(m));
  const result = spawnSync(process.execPath, [require.resolve("jest/bin/jest"),
    "--runInBand","--no-cache","--silent","src/modules/claim/tests"], {
    cwd:root,env,encoding:"utf8",timeout:110000,
  });
  const report=(result.stderr+"\n"+result.stdout)
    .split("\n").filter(l=>/^(FAIL |PASS |Tests:|Test Suites:|\s*● |\s*(ValidationError|Cannot find module):?)/.test(l))
    .slice(0,16).join("\n");
  assert.equal(result.status,0,report);
  assert.match(report,/Tests:\s+\d+ passed/);
  t.diagnostic(report.match(/Tests:\s+\d+ passed/)?.[0]);
});

test("node direct and visual generation refuse an old calculation runtime before writing, reviewed upgrade preserves authored files", {
  skip:!live,timeout:220000,
}, async t=>{
  const {root,workspace,run}=await generate(t,"node",m=>applyTerms(m));
  const core=path.join(root,"src/core/utils/formulas.js");
  const expected=fs.readFileSync(core,"utf8");
  assert.match(expected,/supportsRateCalculations: true/);
  const authored=path.join(root,"src/modules/claim/entities/claim.js");
  fs.appendFileSync(authored,"\n// Authored formatting remains intact.\n");
  const saved=fs.readFileSync(authored,"utf8");
  const generated=path.join(root,"src/modules/claim/_generated/fieldRules.js");
  fs.appendFileSync(generated,"\n// Preserve until a reviewed upgrade.\n");
  const old=fs.readFileSync(generated,"utf8");
  const sql=path.join(root,"src/core/db/sql.js");
  const adapter=fs.readFileSync(sql,"utf8");
  const needsUpgrade = e => /upgrade[\s\S]*(charge|count share)/i.test(e.stderr?.toString()||"");
  fs.writeFileSync(sql,adapter.replace("if (!preserveRateInstant)", "if (true)"));
  assert.throws(()=>run("generate","claim"),needsUpgrade);
  assert.equal(fs.readFileSync(generated,"utf8"),old);
  fs.writeFileSync(sql,adapter);
  fs.writeFileSync(core,expected.replace("supportsRateCalculations: true","supportsRateCalculations: false"));
  assert.throws(()=>run("generate","claim"),needsUpgrade);
  assert.throws(()=>run("add-module","revision","--fields","note:string"),needsUpgrade);
  assert.ok(!fs.existsSync(path.join(root,"src/modules/revision")));
  const {revision,design}=workspace.read();
  await assert.rejects(workspace.review(revision,design),/upgrade[\s\S]*(charge|count share)/i);
  assert.equal(fs.readFileSync(generated,"utf8"),old);
  const upgrade=await workspace.review(revision,design,"upgrade");
  assert.equal(fs.readFileSync(generated,"utf8"),old);
  workspace.apply(upgrade.id);
  assert.equal(fs.readFileSync(core,"utf8"),expected);
  assert.equal(fs.readFileSync(authored,"utf8"),saved);
  run("generate","claim");
  assert.equal(fs.readFileSync(authored,"utf8"),saved);
  assert.equal(workspace.read().design.modules[0].behavior.computed.fee.rate.tolerance,"0.01");
});
