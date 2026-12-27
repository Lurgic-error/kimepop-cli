const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomBytes } = require("node:crypto");
const { workflowNetwork, owners, eventId, decisions, payload } = require("./fixtures/workflow-network.cjs");
const { integrationFiles } = require("../gui/integrations.js");
const { contracts } = require("../templates/core/service-links/contract.js");
const { mapFields, validPayload } = require("../templates/core/service-links/transport.js");

function ownerProjection(manifest, links, owner) {
  // The archive owns one copy on each side of a connection.
  const scoped = links.filter(l=>l.source===owner || l.target===owner);
  const files = integrationFiles(manifest,scoped,owner);
  const cfg = contracts(JSON.parse(files["integrations/contracts.json"]));
  assert.equal(cfg.service,owner);
  assert.deepEqual(cfg.integrations,scoped);
  return { files, cfg };
}

test("guarded workflows retain 5,000 enabled event bindings in the map and both sides of each generated contract", async t=>{
  const { readDesign, plan, servicePlans } = await import("../gui/web/design.mjs");
  const { ownersOf, contractReview, topology } = await import("../gui/web/project-model.mjs");
  const { simulate } = await import("../gui/web/project-links.mjs");
  const draft = await workflowNetwork();
  const raw = JSON.stringify(draft);
  const start = performance.now();
  const design = readDesign(raw);
  const manifest = ownersOf(design);
  const services = servicePlans(plan(design));
  assert.equal(services.length,100);
  for(const runtime of ["go","node"]) assert.equal(services.filter(s=>s.runtime===runtime).length,50);
  for(const service of services) {
    assert.equal(service.modules.length,1);
    const {behavior} = service.modules[0];
    assert.deepEqual(behavior.workflowPolicy.guards[1],{
      from:"submitted",to:"approved",rule:"eligible",permission:"claims:approve",independent:true,reason:true,
    });
    assert.deepEqual(Object.entries(behavior.transitions).flatMap(([from,tos])=>tos.map(to=>[from,to])),decisions);
  }
  const a = design.architecture;
  const links = a.integrations;
  const graph = topology(a);
  assert.deepEqual(a.relations??[],[]);
  assert.equal(graph.edges.length,5000);
  assert.equal(graph.inbound.size,100);
  assert.equal(graph.outbound.size,100);
  for(const edges of graph.outbound.values()) assert.equal(edges.length,50);
  for(const edge of graph.edges) {
    assert.equal(edge.trigger,"changeStatus");
    assert.equal(edge.kind,"event");
    assert.equal(edge.status,"Source definition");
    assert.equal(edge.enabled,true);
    assert.equal(edge.contract,edge.topic);
    assert.deepEqual(edge.mapped,["f1","f2"]);
    assert.deepEqual(simulate(edge,JSON.stringify(payload)),{reference:"CASE-A",quantity:3});
    const mapped = mapFields(edge,{...payload,verified:true,reviewNote:"unmapped"});
    assert.deepEqual({...mapped},{reference:"CASE-A",quantity:3});
    assert.ok(validPayload(edge,mapped));
  }
  const validationMs = Math.round(performance.now()-start);
  const seen = {publish:new Set(),subscribe:new Set()};
  const projection = performance.now();
  let bytes = 0;
  for (const owner of owners) {
    const { files,cfg } = ownerProjection(manifest,links,owner);
    const {channels} = JSON.parse(files["integrations/asyncapi.json"]);
    assert.equal(Object.keys(channels).length,cfg.integrations.length);
    bytes += Object.values(files).reduce((sum,b)=>sum+b.length,0);
    for(const link of cfg.integrations) {
      const direction = link.source===owner?"publish":"subscribe";
      const messages = channels[link.topic][direction].message.oneOf;
      assert.equal(messages.length,1);
      assert.equal(messages[0].name,link.id);
      const body = messages[0].payload;
      assert.deepEqual(body["x-trigger-transition"],link.transition);
      assert.equal(body["x-enabled"],true);
      assert.equal(body["x-required-permission"],"claim:create");
      assert.equal(body["x-target"],link.target);
      assert.deepEqual(body.required,["reference","quantity"]);
      seen[direction].add(link.id);
    }
  }
  assert.equal(seen.publish.size,5000);
  assert.deepEqual(seen.subscribe,seen.publish);
  const projectionMs = Math.round(performance.now()-projection);
  assert.deepEqual(contractReview(a).duplicates,[
    "delivery-99-46, delivery-99-47, delivery-99-49","delivery-99-48, delivery-99-49",
  ]);
  const off = links.find(l=>l.id===eventId(99,47));
  off.enabled = false;
  const report = contractReview(a);
  assert.deepEqual(report.disabled,[off.id]);
  assert.deepEqual(report.duplicates,["delivery-99-46, delivery-99-49","delivery-99-48, delivery-99-49"]);
  assert.deepEqual(topology(a).edges.filter(e=>e.status==="Disabled").map(e=>e.id),[off.id]);
  for (const owner of [off.source,off.target]) {
    const {cfg} = ownerProjection(manifest,links,owner);
    assert.equal(cfg.integrations.find(l=>l.id===off.id).enabled,false);
  }
  for (const [edit,error] of [
    [{id:links[1].id},/share an environment name/],
    [{transition:["draft","approved"]},/declared transition/],
    [{transition:[]},/source status transition/],
  ]) {
    const changed = JSON.parse(raw);
    Object.assign(changed.architecture.integrations[0],edit);
    assert.throws(()=>servicePlans(plan(readDesign(JSON.stringify(changed)))),error);
  }
  t.diagnostic(JSON.stringify({validationMs,projectionMs,generatedBytes:bytes,publish:seen.publish.size,subscribe:seen.subscribe.size}));
});

if (process.env.KIMEPOP_WORKFLOW_STRESS==="1") test("Node.js stages all 5,000 workflow event bindings in isolated SQLite outboxes, including duplicate and wildcard effects", { timeout:180000 }, async t=>{
  const { ownersOf } = await import("../gui/web/project-model.mjs");
  const draft = await workflowNetwork();
  const manifest = ownersOf(draft);
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"kp-event-scale-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const core = path.join(root,"src/core");
  fs.cpSync(path.join(__dirname,"../templates/core"),core,{recursive:true});
  fs.mkdirSync(path.join(root,"integrations"));
  fs.symlinkSync(path.join(__dirname,"../node_modules"),path.join(root,"node_modules"),"dir");
  const { mount } = require(path.join(core,"service-links"));
  const { signAccessToken } = require(path.join(core,"iam/tokens"));
  const sql = require(path.join(core,"db/sql"));
  const secret = randomBytes(32).toString("hex");
  const config = {app:{apiPrefix:"/api/v1"},auth:{mode:"jwt",jwtSecret:secret}};
  const modules = {claim:{basePath:"claims",repository:true,permissions:{create:"claim:create",changeStatus:"claim:changeStatus"}}};
  const trace = randomBytes(16).toString("hex");
  // Hold only the dispatch timer. No worker sends an HTTP request. Contract
  // startup, authentication, event selection, staging and SQL are real.
  t.mock.timers.enable({apis:["setInterval"]});
  async function replay(owner,links) {
    const { files,cfg } = ownerProjection(manifest,links,owner);
    fs.writeFileSync(path.join(root,"integrations/contracts.json"),files["integrations/contracts.json"]);
    const app = require("express")();
    mount(app,config,modules);
    function begin(tenant) {
      const user = {userId:"example-reviewer",permissions:["claim:changeStatus"]};
      const headers = {authorization:"Bearer "+signAccessToken({...user,tenant},{secret}),traceparent:"00-"+trace+"-1010101010101010-01"};
      return app.locals.serviceLinks.begin({method:"PATCH",baseUrl:"/api/v1/claims",user,get:k=>headers[k]});
    }
    assert.equal(begin("elsewhere"),undefined);
    const source = cfg.integrations.filter(l=>l.source===owner && l.enabled);
    const expected = new Map(source.map(l=>[l.id,l]));
    const model = {schema:{$kimepopIntegration:{module:"claim",read:["reference","quantity"]}}};
    const change = (tx,i,action="STATUS_CHANGED")=>{
      const [from,status] = decisions[i];
      const row = {...payload,reference:"case-"+i,status,verified:true,reviewNote:"unmapped"};
      return begin("default").stage(tx,model,action,[row],[{auditId:owner+"-event-"+i}],from);
    };
    const rows = tx=>tx("kp_documents").where({collection:"_kp_link_outbox"}).select("payload");
    await sql.connect({driver:"sqlite",uri:":memory:"},true);
    try {
      if (owner===owners[0]) await assert.rejects(sql.transaction(async tx=>{
        await change(tx,1);
        assert.ok((await rows(tx)).length>0);
        throw Error("rollback trial");
      }), /rollback trial/);
      await sql.transaction(async tx=>{
        assert.equal((await rows(tx)).length,0);
        await change(tx,1,"WORKFLOW_REVIEWED");
        assert.equal((await rows(tx)).length,0);
        for(let i=0;i<decisions.length;i++) await change(tx,i);
      });
      const committed = await sql.transaction(rows);
      const deliveries = new Set();
      const groups = new Map();
      for(const entry of committed) {
        const task = JSON.parse(entry.payload);
        const link = expected.get(task.link);
        assert.ok(link);
        assert.equal(task.traceId,trace);
        assert.equal(task.attempts,0);
        const index = Number(task.payload.reference.slice("CASE-".length));
        assert.ok(decisions[index]);
        assert.deepEqual(task.payload,{reference:"CASE-"+index,quantity:3});
        if (link.transition) assert.deepEqual(decisions[index],link.transition);
        assert.match(task.eventGroup,/^[a-f0-9]{32}$/);
        if (!groups.has(index)) groups.set(index,task.eventGroup);
        assert.equal(groups.get(index),task.eventGroup);
        deliveries.add(link.id+"/"+index);
      }
      const wanted = source.flatMap(link=>decisions.flatMap(([from,to],i)=>
        !link.transition||link.transition[0]===from&&link.transition[1]===to?[link.id+"/"+i]:[]));
      assert.equal(deliveries.size,committed.length);
      assert.deepEqual(deliveries,new Set(wanted));
      assert.equal(new Set(groups.values()).size,decisions.length);
      return {groups:[...groups.values()],staged:committed.length};
    } finally {
      await sql.disconnect();
    }
  }
  const start = performance.now();
  const groupIds = new Set();
  let staged = 0;
  for(const owner of owners) {
    const sample = await replay(owner,draft.architecture.integrations);
    staged += sample.staged;
    for (const id of sample.groups) groupIds.add(id);
  }
  assert.equal(staged,5003);
  assert.equal(groupIds.size,400);
  draft.architecture.integrations.find(l=>l.id===eventId(99,47)).enabled=false;
  const paused = await replay(owners[99],draft.architecture.integrations);
  assert.equal(paused.staged,52);
  t.diagnostic(JSON.stringify({owners:owners.length,eventGroups:groupIds.size,staged,pausedOwner:paused.staged,replayMs:Math.round(performance.now()-start)}));
});
