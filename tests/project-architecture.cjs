const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const host = require("../gui/server");
const model = () => import("../gui/web/project-model.mjs");
const library = () => import("../gui/web/design.mjs");

async function sample() {
  const { starter } = await library();
  const design = starter();
  design.database = design.nodeDatabase = "sqlite";
  design.modules[2].service = "partners";
  design.modules[1].service = "taxonomy";
  const { architectureFor } = await model();
  design.architecture = architectureFor(design);
  design.architecture.project.name = "Distribution";
  return design;
}

test("logical domain membership belongs to the exact service and module through reorder and review", async () => {
  const { readDesign } = await library();
  const { architectureFor, catalogueChanges } = await model();
  const design = await sample();
  const a = design.architecture;
  a.services[0].domains = ["Inventory", "Ordering"];
  a.services[1].domains = ["Finance"];
  const resource = a.resources.find((r) => r.service === design.name);
  const before = structuredClone(a);
  resource.logicalDomain = "Ordering";
  const restored = readDesign(JSON.stringify(design));
  restored.modules.reverse();
  const next = architectureFor(restored);
  assert.equal(next.resources.find((m) => m.id === resource.id).logicalDomain, "Ordering");
  assert.equal(next.resources.filter((m) => m.logicalDomain).length, 1);
  assert.ok(catalogueChanges(before, a).some((row) => row.includes("Ordering") && row.includes(resource.name)));
  for (const domain of [null, "Finance", "ordering", "", " Planning ", [], { label: "Ordering" }]) {
    resource.logicalDomain = domain;
    assert.throws(() => readDesign(JSON.stringify(design)), /domain/i);
  }
  delete resource.logicalDomain;
  assert.deepEqual(architectureFor(readDesign(JSON.stringify(design))), before);
});

test("a saved project keeps stable service and member IDs independent of ordering and project label", async () => {
  const { readDesign, plan, servicePlans, starter } = await library();
  const { architectureFor, resourceId } = await model();
  const d = await sample();
  const copy = readDesign(JSON.stringify(d));
  const a = d.architecture;
  assert.equal(a.services.length, 3);
  assert.equal(new Set(a.services.map(s => s.id)).size, 3);
  assert.equal(a.resources.length, 3);
  assert.deepEqual(plan(copy).architecture, a);
  assert.equal(plan(copy).name, "inventory-api");
  assert.equal(plan(copy).architecture.project.name, "Distribution");
  copy.modules.reverse();
  copy.architecture.project.name = "Supply";
  const changed = architectureFor(copy);
  assert.equal(changed.project.id, a.project.id);
  for (const s of a.services) assert.equal(changed.services.find(t => t.name === s.name).id, s.id);
  for (const m of d.modules) for (const field of m.fields)
    assert.equal(resourceId(changed, m.name, field.name), resourceId(a, m.name, field.name));
  assert.equal(servicePlans(plan(copy)).length, 3);
  assert.deepEqual(readDesign(JSON.stringify(starter())), starter());
  assert.equal(plan(starter()).architecture, undefined);
});

test("reject bad identifiers, stale references, invalid coordinates and undeclared secrets at design load", async () => {
  const { readDesign } = await library();
  const design = await sample();
  for (const bad of [
    a => a.version++,
    a => a.project.id = "",
    a => a.services[0].id = a.services[1].id,
    a => a.services[0].name = "stranger",
    a => a.services[0].x = "20",
    a => a.services[0].x = -1,
    a => a.services[1].token = "invalid",
    a => a.resources[0].service = "partners",
    a => a.integrations = [{ source: "partners", target: "missing" }],
    a => a.project.privateKey = "invalid",
    a => a.requirements.push({ id: "ABC", service: "unknown" }),
  ]) {
    const d = structuredClone(design);
    bad(d.architecture);
    assert.throws(() => readDesign(JSON.stringify(d)), undefined, String(bad));
  }
});

test("impact follows the configured graph, separates cycles and preserves direction", async () => {
  const { graphAnalysis, impact } = await model();
  const d = await sample();
  const a = d.architecture;
  const edge = (source, target, i) => ({ source, target, id: "link" + i, enabled: true });
  a.integrations.push(edge("partners","inventory-api",1), edge("inventory-api","taxonomy",2));
  assert.deepEqual(impact(a,"taxonomy").direct, ["inventory-api"]);
  assert.deepEqual(impact(a,"taxonomy").transitive, ["partners"]);
  assert.deepEqual(graphAnalysis(a).cycles, []);
  a.integrations.push(edge("taxonomy","inventory-api",3));
  assert.deepEqual(graphAnalysis(a).cycles, [["inventory-api","taxonomy"]]);
  assert.deepEqual(impact(a,"taxonomy").transitive, ["partners"]);
});

test("source archive carries the versioned project record through the normal generation boundary", async t => {
  const d = await sample();
  const owner = d.architecture.services[0];
  Object.assign(owner, { owner:"Inventory team", unit:"supply", x:472, y:296 });
  (d.architecture.relations ??= []).push({
    id:crypto.randomUUID(), from:owner.id, to:"external:dispatch", kind:"external",
    contract:"publishReceipt", version:"3", proposal:true, resource:"", field:"",
    safeguards:{authentication:"mtls",failure:"reject",access:"permitted"},
    method:"", path:"", permission:"", description:"", evidence:"",
  });
  const { plan } = await library();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"kp-arch-"));
  t.after(() => fs.rmSync(dir,{force:true,recursive:true}));
  const server = await host({port:"0",chooseFolder:async()=>path.join(dir,d.name)});
  t.after(()=>server.close());
  const origin = "http://127.0.0.1:"+server.address().port;
  const post = (url,value={},session="")=>fetch(origin+url,{method:"POST",headers:{Origin:origin,"X-Kimepop-Session":session,"Content-Type":"application/json"},body:JSON.stringify(value)});
  const download = await post("/generate",plan(d));
  assert.equal(download.status,200);
  const zip=unzipSync(new Uint8Array(await download.arrayBuffer()));
  const record=zip[d.name+"/project.kimepop.json"];
  assert.ok(record, "Missing workspace project identity");
  assert.deepEqual(JSON.parse(Buffer.from(record)),d.architecture);
  for(const [file,bytes] of Object.entries(zip)){
    const target=path.join(dir,file);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,bytes);
  }
  const {session}=await (await post("/choose")).json();
  const data=await (await post("/project",{},session)).json();
  assert.deepEqual(data.architecture,d.architecture);
  assert.equal(data.architecture.project.name,"Distribution");
  assert.equal(data.architecture.project.id,d.architecture.project.id);
  assert.equal(data.services[0].name,d.name);
  const bad=plan(d);
  bad.architecture.relations[0].safeguards.failure="invalid";
  assert.ok([400,422].includes((await post("/generate",bad)).status));
  bad.architecture.relations[0].safeguards.failure="reject";
  bad.architecture.project.token="invalid";
  assert.ok([400,422].includes((await post("/generate",bad)).status));
});

test("the same module name in two services keeps independent field identities across reload and reordering",async()=>{
  const { architectureFor,resourceId }=await model();
  const { starter }=await library();
  const d=starter();
  d.modules.push({...structuredClone(d.modules[0]),service:"payments"});
  const a=d.architecture=architectureFor(d);
  const p=resourceId(a,"product","name","payments");
  assert.notEqual(p,resourceId(a,"product","name",d.name));
  assert.throws(()=>resourceId(a,"product","name"));
  d.modules.reverse();
  assert.equal(resourceId(architectureFor(d),"product","name","payments"),p);
  const local=d.modules.find(m=>m.service==="payments");
  const removed=local.fields.shift();
  d.architecture=architectureFor(d);
  local.fields.unshift(removed);
  assert.notEqual(resourceId(architectureFor(d),"product","name","payments"),p);
});

const workspaceSetup=require("./workspace-fixture.cjs");
for(const runtime of ["node","go"])test(runtime+" workspace architecture needs explicit review, a fresh revision and a selected root",async t=>{
  const {root,request,read,review,apply,pick}=await workspaceSetup(t,runtime);
  const file=path.join(root,"project.kimepop.json");
  const initial=await read();
  const payload={revision:initial.revision};
  await request("/architecture",payload,403,"");
  const {session}=await request("/service",{...payload,name:"vendors"});
  await request("/architecture",payload,403,session);
  await request("/architecture",{...payload,path:"."},422);
  const result=await request("/architecture",payload);
  assert.equal(result.persisted,false);
  assert.equal(result.modules.length,2);
  const a=result.architecture;
  assert.equal(a.services.length,2);
  assert.equal(a.resources.length,2);
  assert.deepEqual((await request("/architecture",payload)).architecture,a,"a read cannot reshuffle identities");
  assert.ok(!fs.existsSync(file));
  a.project.name="Trade";
  const next={operation:"architecture",architecture:a};
  const stage=await review(initial,next);
  assert.deepEqual(stage.files,[{path:"project.kimepop.json",action:"Add"}]);
  assert.equal(fs.existsSync(file),false);
  const after=await apply(stage);
  assert.equal(after.architecture.project.name,"Trade");
  assert.notEqual(initial.revision,after.revision);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),a);
  const reopened=await request("/project",{},200,await pick());
  assert.deepEqual(reopened.architecture,a);
  await request("/architecture",payload,422);
  const input={operation:"architecture",architecture:structuredClone(a)};
  input.architecture.project.id=crypto.randomUUID();
  await review(reopened,input,422);
  input.architecture.project={...a.project,name:"Trade 2"};
  const staged=await review(reopened,input);
  const concurrent=structuredClone(a);
  concurrent.project.description="Concurrent edit";
  fs.writeFileSync(file,JSON.stringify(concurrent));
  await apply(staged,422);
  assert.deepEqual((await read()).architecture,concurrent);
  const bad=structuredClone(concurrent);
  bad.project.description="password=private-example";
  await review(await read(),{operation:"architecture",architecture:bad},422);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),concurrent);
  const bytes=fs.readFileSync(file);
  fs.renameSync(file,file+".copy");
  fs.symlinkSync(file+".copy",file);
  await request("/project",{},422);
  assert.ok(fs.readFileSync(file+".copy").equals(bytes));
});
