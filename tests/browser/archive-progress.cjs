const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {unzipSync}=require("fflate");
const {browserType}=require("./fixture-engine.cjs");
const host=require("../../gui/server");
async function designer(t) {
 const child=require("node:child_process").spawn(process.env.KIMEPOP_GO,["gui","--designer","--port","0"],{
   stdio:["ignore","pipe","ignore"],
 });
 t.after(()=>child.kill());
 return new Promise((resolve,reject)=>{
   child.once("error",reject);
   child.once("exit",()=>reject(Error("Go designer stopped.")));
   let output="";
   child.stdout.on("data",part=>{
     output+=part;
     const origin=output.match(/http:\/\/127\.0\.0\.1:\d+/);
     if(origin)resolve(origin[0]);
   });
 });
}
async function fixture(t, runtime="node", embedded=false) {
 const {starter}=await import("../../gui/web/design.mjs");
 const d=starter();d.runtime=runtime;d.nodeDatabase="sqlite";
 if(runtime==="go")d.database="sqlite";
 d.modules.forEach((m,i)=>{ if(i) m.service=["","taxonomy","partners"][i] });
 const server=embedded ? null : await host({port:0,chooseFolder:null});
 const origin=embedded ? await designer(t) : "http://127.0.0.1:"+server.address().port;
 const browser=await browserType.launch();
 t.after(async()=>{await browser.close(); server?.close()});
 const page=await browser.newPage({viewport:{width:768,height:680},reducedMotion:"reduce"});
 if(process.env.KP_AXE)await page.addInitScript({path:process.env.KP_AXE});
 page.setDefaultTimeout(8000);
 const errors=[],sends=[],reads=[],downloads=[];
 page.on("download",file=>downloads.push(file));
 page.on("pageerror",e=>errors.push(e.message));
 page.on("request",r=>{
   if(r.url()===origin+"/generate")sends.push(r.headers()["x-kimepop-generation"]);
   if(r.url()===origin+"/generation/status")reads.push(r.postDataJSON().id);
 });
 await page.addInitScript(d=>{if(!localStorage.getItem("kimepop.design.1"))localStorage.setItem("kimepop.design.1",JSON.stringify(d));},d);
 await page.goto(origin+"/?view=overview");
 const b=name=>page.getByRole("button",{name,exact:true}).first();
 await b("Generate project").waitFor();
 t.after(()=>assert.deepEqual(errors,[]));
 return {page,b,sends,reads,downloads};
}

async function generations(page,b) {
 const toggle=page.locator("#editor summary").filter({hasText:"Project summary"});
 await toggle.waitFor();
 if(!await toggle.evaluate(el=>el.parentElement.open))await toggle.press("Enter");
 await page.locator(".wb-summary").getByText("Passed",{exact:true}).waitFor();
 const history=b("Generation history");
 assert.equal(await history.count(),1,"Open generation history in the project summary");
 await history.press("Enter");
 const activity=page.getByRole("dialog",{name:"Generation history"});
 await activity.waitFor();
 return activity;
}

for(const target of process.env.KIMEPOP_GO ? ["node","go","go-designer"]: ["node"]) {
 test(target+" archive history survives refresh, records the real ZIP and excludes other designs",async t=>{
   const {page,b,sends}=await fixture(t,target==="node"?"node":"go",target==="go-designer");
   let activity=await generations(page,b);
   await activity.getByText(/No requests for this design/).waitFor();
   await page.keyboard.press("Escape");
   assert.ok(await b("Generation history").evaluate(el=>document.activeElement===el));
   const sizes=[];
   for(let i=0;i<2;i++) {
     const downloaded=page.waitForEvent("download",{timeout:90000});
     await b("Generate project").click();
     const bytes=fs.readFileSync(await(await downloaded).path());
     assert.ok(Object.keys(unzipSync(bytes)).includes("inventory-api/services.json"));
     sizes.push(bytes.length);
     await page.getByRole("heading",{name:"Project generated"}).waitFor();
     await page.keyboard.press("Escape");
     await b("Generate project").waitFor();
   }
   await page.reload();
   activity=await generations(page,b);
   await activity.getByText("Archive received",{exact:true}).first().waitFor();
   assert.equal(await activity.getByText("Archive received",{exact:true}).count(),2);
   for(const size of sizes)assert.ok((await activity.innerText()).includes(size.toLocaleString()+" bytes"));
   const stored=await page.evaluate(()=>JSON.stringify(sessionStorage));
   assert.doesNotMatch(stored,/inventory-api|taxonomy|partners|product|.zip|inventory|fields|category|\/services|apiKey/);
   assert.ok(sends.every(id=>!stored.includes(id)));
   for(const [width,colorScheme,forcedColors,size] of [
     [1440,"light","none",100],[768,"dark","none",100],[768,"light","active",100],[320,"dark","none",200],
   ]) {
     await page.setViewportSize({width,height:width===320?700:890});
     await page.emulateMedia({colorScheme,forcedColors,reducedMotion:"reduce"});
     await page.evaluate(n=>document.documentElement.style.fontSize=n+"%",size);
     assert.ok(await activity.evaluate(d=>[d,...d.querySelectorAll(".body,button,.save-row")].every(el=>el.scrollWidth<=el.clientWidth+1)));
     if(process.env.KP_AXE && (width===320 || width===1440)) {
       const result=await activity.evaluate(async d=>{
         const scan=await window.axe.run(d,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}});
         return scan.violations.map(v=>v.id);
       });
       assert.deepEqual(result,[]);
     }
     if(process.env.KP_EVIDENCE)await page.screenshot({path:require("node:path").join(process.env.KP_EVIDENCE,
       target+"-archive-"+width+"-"+(forcedColors==="active"?"forced":colorScheme)+".png")});
   }
   await page.keyboard.press("Escape");
   await page.evaluate(()=>{
     const key="kimepop.design.1", d=JSON.parse(localStorage.getItem(key));
     d.modules[0].fields[0].name="otherName";
     localStorage.setItem(key,JSON.stringify(d));
   });
   await page.reload();
   activity=await generations(page,b);
   await activity.getByText(/No requests for this design/).waitFor();
   assert.doesNotMatch(await activity.innerText(), /Archive received|bytes/);
   assert.equal(sends.length,2);
 });
}

test("background ZIP progress is scoped to one attempt and an actual three-service archive",async t=>{
 const {page,b,sends,reads}=await fixture(t);
 let status="no response";
 page.on("response",r=>{if(new URL(r.url()).pathname==="/generate")status=String(r.status())});
 const downloaded=page.waitForEvent("download",{timeout:90000});
 await b("Generate project").click();
 await page.getByRole("progressbar",{name:"Services generated"}).waitFor();
 await b("Hide progress").press("Enter");
 await b("View generation").press("Enter");
 const file=await downloaded.catch(async error=>{
   // Bound diagnostics to fixed UI states and counts. Never log plans,
   // local paths, IDs or the body of a failed generation.
   const state=await page.getByRole("heading",{name:/^(Project generated|Generation failed|Generation cancelled|Outcome unknown)$/}).first().textContent({timeout:500}).catch(()=>"no outcome");
   t.diagnostic("Archive transfer · HTTP "+status+" · "+state+" · submissions "+sends.length+" · status checks "+reads.length);
   throw error;
 });
 assert.ok(Object.keys(unzipSync(fs.readFileSync(await file.path()))).includes("inventory-api/services.json"));
 await page.getByRole("heading",{name:"Project generated"}).waitFor();
 assert.equal(sends.length,1);
 assert.match(sends[0],/^[a-f0-9-]{36}$/);
 assert.ok(reads.includes(sends[0]));
 assert.equal(await b("Cancel generation").count(),0);
 await page.keyboard.press("Escape");
 await b("Generate project").waitFor();
});
test("cancelling a live generation confirms its outcome and does not download or resubmit",async t=>{
 const {page,b,sends,downloads}=await fixture(t);
 const started=page.waitForResponse(r=>r.url().endsWith("/generation/status")&&r.ok());
 await b("Generate project").click();
 await started;
 await b("Cancel generation").click();
 await page.getByText("Generation cancelled",{exact:true}).first().waitFor({timeout:20000});
 assert.equal(downloads.length,0);
 assert.equal(sends.length,1);
 await page.keyboard.press("Escape");
 await b("Generate project").waitFor();
 const activity=await generations(page,b);
 await activity.getByText("Generation cancelled",{exact:true}).waitFor();
 assert.doesNotMatch(await activity.innerText(),/Archive received|bytes/);
 assert.equal(sends.length,1);
});
test("an interrupted archive transfer recovers status after refresh without another generation",async t=>{
 const {page,b,sends,reads,downloads}=await fixture(t);
 await page.route("**/generate",async route=>{
   await route.fetch({timeout:60000});
   await route.abort();
 });
 await b("Generate project").click();
 await b("Check status").waitFor({timeout:60000});
 await page.reload();
 await b("Check generation status").click();
 await page.getByText(/archive was prepared/i).waitFor();
 assert.equal(sends.length,1);
 assert.ok(reads.length>=1);
 assert.ok(reads.every(id=>id===sends[0]));
 assert.equal(downloads.length,0);
 await b("Close result").click();
 const activity=await generations(page,b);
 await activity.getByText("Prepared without transfer",{exact:true}).waitFor();
 assert.doesNotMatch(await activity.innerText(),/Archive received|bytes/);
 assert.equal(sends.length,1);
});

test("an incomplete archive stays unresolved until the original generation is checked",async t=>{
 const {page,b,sends,reads,downloads}=await fixture(t);
 await page.route("**/generate",async route=>{
   const response=await route.fetch({timeout:90000});
   assert.equal(response.status(),200);
   const bytes=await response.body();
   assert.ok(bytes.length>2048);
   await route.fulfill({response,body:bytes.subarray(0,1024)});
 });
 await b("Generate project").click();
 const heading=page.getByRole("heading",{name:/^(Project generated|Outcome unknown)$/});
 await heading.waitFor({timeout:90000});
 assert.equal(await heading.innerText(),"Outcome unknown");
 assert.equal(downloads.length,0);
 await page.reload();
 let activity=await generations(page,b);
 await activity.getByText("Outcome unknown",{exact:true}).waitFor();
 // Hold one lookup across a second reload. The next status check must
 // still identify the original attempt, with no second archive request.
 const waiting=page.waitForRequest(r=>new URL(r.url()).pathname==="/generation/status");
 let resume;
 const release=new Promise(resolve=>{resume=resolve});
 await page.route("**/generation/status",async route=>{
   await release;
   await route.abort().catch(()=>{});
 },{times:1});
 try {
   await activity.getByRole("button",{name:"Check status"}).press("Enter");
   assert.equal((await waiting).postDataJSON().id,sends[0]);
   await page.getByRole("heading",{name:"Checking generation…"}).waitFor();
   await page.reload();
 } finally {resume()}
 activity=await generations(page,b);
 await activity.getByText("Outcome unknown",{exact:true}).waitFor();
 await activity.getByRole("button",{name:"Check status"}).press("Enter");
 await page.getByText(/archive was prepared/i).waitFor();
 await b("Close result").click();
 activity=await generations(page,b);
 await activity.getByText("Prepared without transfer",{exact:true}).waitFor();
 assert.doesNotMatch(await activity.innerText(),/Archive received|bytes|Outcome unknown/);
 assert.equal(sends.length,1);
 assert.ok(reads.length&&reads.every(id=>id===sends[0]));
 assert.equal(downloads.length,0);
});

test("local history tolerates blocked storage and keeps generation errors out of tab receipts",async t=>{
 const {page,b,sends,downloads}=await fixture(t);
 await page.route("**/generate",route=>route.fulfill({status:422,body:"synthetic private-user"}));
 await page.evaluate(()=>Object.defineProperty(Storage.prototype,"setItem",{value(){throw Error("Storage unavailable")}}));
 await b("Generate project").click();
 await page.getByRole("heading",{name:"Generation failed"}).waitFor();
 await page.keyboard.press("Escape");
 const activity=await generations(page,b);
 await activity.getByText("Generation failed",{exact:true}).waitFor();
 assert.match(await activity.innerText(), /cannot store history/);
 assert.doesNotMatch(await activity.innerText(),/Archive received|bytes|private-user/);
 assert.equal(sends.length,1);
 assert.equal(downloads.length,0);
});
