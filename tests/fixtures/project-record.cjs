

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { unzipSync } = require("fflate");
const host = require("../../gui/server");

async function fixture(t,runtime,iam){
 const { starter,plan,readDesign }=await import("../../gui/web/design.mjs");
 const { architectureFor }=await import("../../gui/web/project-model.mjs");
 const d=starter();
 d.runtime=runtime;d.database=d.nodeDatabase="sqlite";
 if(iam)d.iam="embedded";
 d.architecture=architectureFor(d);
 const a=d.architecture;
 a.project.name="Distribution";
 a.services[0].label="Local stock";
 a.services[0].x=145;a.services[0].y=350;
 a.requirements.push({id:"STOCK-1",service:d.name,module:"product",criteria:"Authorized readers only.",
    owner:"Inventory",workflow:"",rule:"",test:"",operation:"list"});
 const dir = fs.mkdtempSync(path.join(os.tmpdir(),"kp-record-"));
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 const root=path.join(dir,d.name);
 const server=await host({port:0,chooseFolder:async()=>root});
 t.after(()=>server.close());
 const origin="http://127.0.0.1:"+server.address().port;
 let session="";
 const post=(url,payload={})=>fetch(origin+url,{method:"POST",headers:{origin,connection:"close","x-kimepop-session":session,"content-type":"application/json"},body:JSON.stringify(payload)});
 const send=async(url,payload)=>{
   const response=await post(url,payload);
   if(!response.ok)assert.fail(url+" · "+(await response.text()).slice(0,200));
   return response.json();
 };
 const archive=await post("/generate",plan(d));
 assert.equal(archive.status,200);
 const zip=unzipSync(new Uint8Array(await archive.arrayBuffer()));
 for(const [file,bytes] of Object.entries(zip)){
   const dest=path.join(dir,file);
   assert.ok(dest.startsWith(root+path.sep));
   fs.mkdirSync(path.dirname(dest),{recursive:true});
   fs.writeFileSync(dest,bytes);
 }
 const file=path.join(root,"project.kimepop.json");
 const stored=()=>JSON.parse(fs.readFileSync(file));
 assert.deepEqual(stored(),a);
 const open=async()=>{session=(await send("/choose")).session;return send("/project")};
 return {a,open,send,post,stored,file,root,readDesign,architectureFor,url:view=>origin+"/?view="+view+"#project="+session};
}

module.exports=fixture;
