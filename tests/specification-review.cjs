const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {fixture} = require("./fixtures/module-regeneration.cjs");
const project = require("../gui/project");

for(const task of ["fmt","spec-migrate"]) {
  test("Go " + task + " stages only the native source change, checks the receipt and restores exact originals", async t => {
    const {root,filename,launch,run}=fixture(t,true);
    for(const name of ["product","product/note","supplier"]) {
      const file = path.join(root,filename(name));
      const spec = JSON.parse(fs.readFileSync(file));
      if(name==="supplier") spec.specVersion=1;
      else delete spec.specVersion;
      spec.description='A  literal "with quotes" and \\ escapes';
      fs.writeFileSync(file,JSON.stringify(spec));
      fs.chmodSync(file,0o640);
    }
    const before=project.sourceFiles(root);
    const {request}=await launch();
    const {revision}=await request("/project");
    const payload={task,revision};
    await request("/review",payload,403,"");
    const plan=await request("/review",payload);
    const expected = ["product","product/note",...(task==="fmt"?["supplier"]:[])].map(filename).sort();
    assert.deepEqual(plan.files.map(f=>f.path).sort(),expected);
    assert.ok(plan.files.every(f=>f.action==="Update" && f.origin==="definition" && f.diff?.includes("literal")));
    assert.equal(plan.specifications,task);
    assert.equal(plan.recoverable,true);
    assert.deepEqual(project.sourceFiles(root),before);
    const saved=await request("/apply",{id:plan.id});
    assert.equal(saved.state,"saved");
    assert.equal(saved.sourceUndo?.receipt,plan.id);
    assert.equal((await request("/apply/status",{id:plan.id})).state,"saved");
    assert.equal((await request("/apply",{id:plan.id})).revision,saved.revision);
    const after=project.sourceFiles(root);
    for(const [rel,file] of before){
      if(!expected.includes(rel)) assert.deepEqual(after.get(rel),file);
      else {
        assert.equal(after.get(rel).mode,file.mode);
        assert.deepEqual(fs.readFileSync(path.join(root,saved.backup,rel)),file.data);
        const doc=JSON.parse(file.data);
        if(task==="spec-migrate") doc.specVersion=1;
        assert.deepEqual(JSON.parse(after.get(rel).data),doc);
      }
    }
    assert.deepEqual((await request("/source/history")).items.map(r=>r.kind),[task]);
    assert.deepEqual((await request("/review",{task,revision:saved.revision})).files,[]);
    const undo=await request("/review",{task:"restore-source",receipt:plan.id,revision:saved.revision});
    assert.equal(undo.files.length,expected.length);
    const restored=await request("/apply",{id:undo.id});
    assert.equal(restored.revision,revision);
    assert.deepEqual(project.sourceFiles(root),before);
    run(task);
    assert.deepEqual(project.sourceFiles(root),after);
  });
}

test("Go specification review refuses mixed envelopes, duplicate members, stale source, protected previews and a local launcher",async t=>{
  const {root,filename,launch,change}=fixture(t,true);
  change("product","accessToken");
  const {request,origin,session}=await launch();
  const {revision,design}=await request("/project");
  const payload={task:"fmt",revision};
  for(const extra of [{design},{module:"product"},{receipt:"bad"},{inspect:{}},{revision:"stale"},{file:filename("product")}])
    await request("/review",{...payload,...extra},422);
  const response=await fetch(origin+"/review",{method:"POST",body:JSON.stringify(payload).replace('"task":','"ta\\u0073k":"spec-migrate","task":'),headers:{origin,"content-type":"application/json","x-kimepop-session":session}});
  assert.equal(response.status,400);
  const untrusted=project(root,[path.join(root,"kimepop.json")]);
  await assert.rejects(untrusted.reviewSpecifications(revision,"fmt"),/trusted Go CLI outside/);
  const plan=await request("/review",payload);
  const item=plan.files.find(f=>f.path===filename("product"));
  assert.ok(item);
  assert.equal(item.diff,undefined);
  assert.ok(!JSON.stringify(plan).includes("accessToken"));
  change("supplier");
  const stale=project.sourceFiles(root);
  await request("/apply",{id:plan.id},422);
  assert.equal((await request("/apply/status",{id:plan.id})).state,"rejected");
  assert.deepEqual(project.sourceFiles(root),stale);
  const file=path.join(root,filename("supplier"));
  fs.writeFileSync(file,fs.readFileSync(file,"utf8").replace('"name":','"na\\u006de":"other","name":'));
  const current=await request("/project");
  await request("/review",{task:"fmt",revision:current.revision},422);
});
test("Node.js project rejects Go specification review and preserves all files",async t=>{
  const {root,launch}=fixture(t,false);
  const before=project.sourceFiles(root);
  const {request}=await launch();
  const {revision}=await request("/project");
  for(const task of ["fmt","spec-migrate"])await request("/review",{task,revision},422);
  assert.deepEqual(project.sourceFiles(root),before);
});
