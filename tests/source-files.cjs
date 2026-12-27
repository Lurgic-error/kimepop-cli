const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { commit } = require("../gui/source-files");
const file=(text,mode=0o600)=>({data:Buffer.from(text),mode});
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"kp-commit-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const id=randomUUID();
  const previous=path.join(root,"services.json");
  fs.writeFileSync(previous,"before",{mode:0o600});
  const backup=path.join(root,".kimepop/.gui-backups",id);
  const changes=[{rel:"services/billing/src/app.js",next:file("new")},{rel:"services.json",old:file("before"),next:file("after")}];
  return {root,backup,id,previous,changes};
}
test("interrupted replacement preserves the original bytes and removes only the new files",t=>{
  const {root,previous,backup,id,changes}=fixture(t);
  const write=fs.writeFileSync;
  const data=changes[1].next.data;
  let fault=false;
  t.mock.method(fs,"writeFileSync",function(target,bytes,opts){
    if(bytes===data){
      fault=true;
      write(target,bytes.subarray(0,2),opts);
      throw new Error("interrupted write");
    }
    return write(target,bytes,opts);
  });
  assert.throws(()=>commit(root,id,changes,"services/billing"));
  assert.ok(fault);
  assert.equal(fs.readFileSync(previous,"utf8"),"before");
  assert.equal(fs.readFileSync(path.join(backup,"services.json"),"utf8"),"before");
  assert.equal(fs.existsSync(path.join(root,"services/billing")),false);
});
test("adding over an authored sibling rolls the earlier changes back",t=>{
  const {root,previous,backup,id,changes}=fixture(t);
  const authored=path.join(root,"unchanged");
  fs.writeFileSync(authored,"user");
  changes.push({rel:"unchanged",next:file("mine")});
  assert.throws(()=>commit(root,id,changes,"services/billing"),/Could not apply/);
  assert.equal(fs.readFileSync(authored,"utf8"),"user");
  assert.equal(fs.readFileSync(previous,"utf8"),"before");
  assert.equal(fs.readFileSync(path.join(backup,"services.json"),"utf8"),"before");
  assert.equal(fs.existsSync(path.join(root,"services")),false);
});
test("source and backup permissions are preserved under a private process umask",t=>{
  if(process.platform==="win32")return;
  const {root,previous,backup,id,changes}=fixture(t);
  fs.chmodSync(previous,0o640);
  changes[1].old.mode=0o640;changes[1].next.mode=0o750;
  const initial=process.umask(0o077);
  try{commit(root,id,changes,"services/billing")}finally{process.umask(initial)}
  assert.equal(fs.statSync(previous).mode&0o777,0o750);
  assert.equal(fs.statSync(path.join(backup,"services.json")).mode&0o777,0o640);
  assert.equal(fs.statSync(backup).mode&0o777,0o700);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(backup,"added.json"))),["services/billing/src/app.js"]);
});
test("changing only file permissions invalidates a reviewed original",t=>{
  if(process.platform==="win32")return;
  const {root,previous,id,changes}=fixture(t);
  fs.chmodSync(previous,0o644);
  assert.throws(()=>commit(root,id,changes,"services/billing"));
  assert.equal(fs.readFileSync(previous,"utf8"),"before");
  assert.equal(fs.statSync(previous).mode&0o777,0o644);
});
