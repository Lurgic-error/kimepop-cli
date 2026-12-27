const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const {unzipSync}=require("fflate");
const host=require("../../gui/server");
const {browserType}=require("./fixture-engine.cjs");
const {chooseLocalJSON}=require("../fixtures/local-file-picker.cjs");

const field=(name,type="string",required=false)=>({name,type,required,array:false,arg:""});
function fixture(runtime){
  return {version:1,name:"orders",database:"sqlite",nodeDatabase:"sqlite",runtime,enterprise:false,modules:[
    {name:"order",domain:"",statuses:[],fields:[field("code","string",true),field("count","integer"),field("secretCode")]},
    {name:"invoice",service:"invoicing",domain:"",statuses:[],fields:[field("reference","string",true),field("quantity","integer"),field("memo")]}
  ]};
}
async function open(t,runtime="node",width=1440,workflow=false){
 const d=fixture(runtime);
 if(workflow==="sync"){
   d.modules[1].fields.push(field("sourceStream","string",true),field("sourceSequence","integer",true));
 }else if(workflow==="nested"){
   d.modules[0].fields.push(field("invoiceKey","string",true));
   d.modules.push({name:"invoice/entry",service:"invoicing",domain:"",statuses:[],fields:[field("reference","string",true)]});
 }else if(workflow)Object.assign(d.modules[0],{statuses:["open","held","failed"],behavior:{transitions:{open:["held"],held:["failed"],failed:["open"]}}});
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"kp-link-studio-"));
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 const server=await host({port:0,chooseFolder:async()=>path.join(dir,"orders")});
 t.after(()=>server.close());
 const browser=await browserType.launch();
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width,height:940},colorScheme:runtime==="go"?"dark":"light",reducedMotion:"reduce"});
 page.setDefaultTimeout(8500);
 const errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 t.after(()=>assert.deepEqual(errors,[]));
 await page.addInitScript(d=>{
   if(!location.hash&&!localStorage.getItem("kimepop.design.1"))localStorage.setItem("kimepop.design.1",JSON.stringify(d));
 },d);
 const origin="http://127.0.0.1:"+server.address().port;
 await page.goto(origin+"/?view=architecture");
 await page.locator(".architecture-stage").waitFor();
 const b=(name,root=page)=>root.getByRole("button",{name,exact:true}).first();
 const dialog=page.locator("dialog[open]").last();
 const read=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("kimepop.design.1")).architecture);
 const choose=async(name,value)=>{
   await dialog.getByRole("button",{name:new RegExp("^"+name+" ·")}).first().press("Enter");
   await page.getByRole("option",{name:value,exact:true}).press("Enter");
 };
 const cap=async tag=>{if(process.env.KP_EVIDENCE)await page.screenshot({path:path.join(process.env.KP_EVIDENCE,runtime+"-"+tag+".png")})};
 return {b,page,dialog,read,choose,cap,dir,origin,server};
}
async function configure(ctx,rest=false,ordered=false){
 const {b,page,dialog,choose,cap}=ctx;
 await b("Integrations").click();
 await b("New integration",dialog).click();
 await choose("Source service","orders");
 await choose("Target service","invoicing");
 if(!rest){
   await choose("Trigger","changeStatus");
   await choose("When status changes","failed → open");
   await choose("Protocol","Event");
   await dialog.getByLabel("Event topic",{exact:true}).fill("orders.confirmed");
 }
 await cap("setup");
 await b("Map fields",dialog).click();
 assert.doesNotMatch(await dialog.innerText(),/\b(?:undefined|null)\b/);
 await b("Delivery policy",dialog).click();
 assert.match(await dialog.getByRole("alert").innerText(),/Map/);
 await dialog.getByRole("button",{name:/^Source for reference ·/}).click();
 assert.equal(await page.getByRole("option",{name:/secretCode|count/}).count(),0);
 await page.getByRole("option",{name:"code",exact:true}).press("Enter");
 await choose("Transform reference","Uppercase");
 await choose("Source for quantity","count");
 await cap("mapping");
 await b("Delivery policy",dialog).press("Enter");
 if(!rest){
   await choose("Sender authentication","OAuth client credentials");
   await choose("First delivery","Daily");
   const utc=dialog.getByLabel("Time (UTC)",{exact:true});
   await utc.fill("24:31");
   await b("Review integration",dialog).click();
   assert.match(await dialog.getByRole("alert").innerText(),/UTC/);
   assert.ok(await utc.evaluate(el=>el===document.activeElement));
   await utc.fill("hour");
   await b("Review integration",dialog).click();
   assert.match(await dialog.getByRole("alert").innerText(),/UTC/);
   await utc.fill("17:45");
   const size=page.viewportSize();
   for(const width of [768,320]){
     await page.setViewportSize({width,height:760});
     await page.evaluate(s=>document.documentElement.style.fontSize=s+"%",width===320?200:100);
     await utc.scrollIntoViewIfNeeded();
     await cap("schedule-"+width);
     assert.equal(await utc.inputValue(),"17:45");
     assert.ok(await utc.evaluate(el=>{
       for(let node=el;node;node=node.parentElement){
         if(node.scrollWidth>node.clientWidth+2 && node.clientWidth>0)return false;
         if(node.tagName==="DIALOG")break;
       }
       return true;
     }),"daily time and container fit");
   }
   await page.setViewportSize(size);
   await page.evaluate(()=>document.documentElement.style.fontSize="");
   await cap("schedule");
 }
 await dialog.getByLabel("Keep delivery receipts",{exact:true}).check();
 if(ordered)await dialog.getByLabel("Keep events in record order",{exact:true}).check({force:true});
 await dialog.getByLabel("Retries",{exact:true}).fill("2");
 await dialog.getByLabel("Enable delivery",{exact:true}).check({force:true});
 await b("Review integration",dialog).click();
 assert.match(await dialog.innerText(),/\/api\/v1\/invoices/);
 assert.match(await dialog.innerText(),/invoice:create/);
 await dialog.getByRole("heading",{name:"Generation review"}).evaluate(el=>el.scrollIntoView({block:"start"}));
 await cap("review");
 ctx.preview=await dialog.innerText();
 for(const [index,name] of ["orders","invoicing"].entries()){
   assert.ok((await dialog.innerText()).includes("Suggested port "+(3100+index)));
   assert.ok((await dialog.innerText()).includes("services/"+name+"/integrations/"));
 }
 assert.match(await dialog.innerText(),/contracts\.json/);
 assert.match(await dialog.innerText(),/asyncapi\.json/);
 assert.match(await dialog.innerText(),/openapi\.json/);
 await b("Save integration",dialog).click();
 await page.locator("dialog[open]").waitFor({state:"detached"});
 await b("Edit integration").waitFor();
}
async function openSource(ctx,output){
 const {dir,page,origin}=ctx;
 for(const [file,bytes] of Object.entries(output)){
   const target=path.join(dir,file);
   fs.mkdirSync(path.dirname(target),{recursive:true});
   fs.writeFileSync(target,bytes);
 }
 const member=await page.evaluate(async()=> (await (await fetch("/choose",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})).json()).session);
 assert.ok(member);
 await page.goto(origin+"/?view=workspace&map=architecture#project="+member);
 await page.locator(".architecture-stage").waitFor({timeout:30000});
}
for(const runtime of ["go","node"])test(runtime+" contract from the diagram to a generated archive and reviewed workspace edit",async t=>{
 const ctx=await open(t,runtime,1440,true);
 const {page,b,dialog,read,cap,dir,choose}=ctx;
 await configure(ctx,false,runtime==="go");
 const saved=(await read()).integrations[0];
 assert.equal(saved.enabled,true);
 assert.equal(saved.deliverAt,"17:45");
 assert.deepEqual(saved.transition,["failed","open"]);
 assert.equal(saved.auditReceipts,true);
 assert.equal(saved.clientCredentials,true);
 assert.match(ctx.preview,/_TOKEN_URL/);
 assert.equal(saved.ordered,runtime==="go"?true:undefined);
 assert.deepEqual(saved.mappings,[{from:"code",to:"reference",type:"string",required:true,transform:"uppercase"},{from:"count",to:"quantity",type:"integer",required:false,transform:"copy"}]);
 await b("Test mapping").click();
 await dialog.getByLabel("Source JSON").fill('{"code":"go","count":0}');
 await b("Run simulation").click();
 assert.match(await dialog.innerText(),/"reference": "GO"/);
 assert.match(await dialog.innerText(),/"quantity": 0/);
 await b("Close",dialog).click();
 await b("Undo").click();
 assert.equal((await read()).integrations.length,0);
 await b("Redo").click();
 await page.reload();
 assert.deepEqual((await read()).integrations,[saved]);
 await b("Integrations").click();
 const search=dialog.getByLabel("Search integrations");
 await search.fill("no-such-module");
 assert.equal(await b("Export contracts",dialog).isEnabled(),false);
 await search.fill("invoicing");
 await b("Export contracts",dialog).press("Enter");
 await choose("Service","orders");
 assert.match(await dialog.innerText(),/1 integration/);
 await cap("export");
 for(const width of [768,320]){
   await page.setViewportSize({width,height:710});
   await page.evaluate(s=>document.documentElement.style.fontSize=s+"%",width===320?200:100);
   await b("Download OpenAPI",dialog).focus();
   await b("Download OpenAPI",dialog).scrollIntoViewIfNeeded();
   const geometry=await dialog.evaluate(el=>{
     const buttons=Array.from(el.querySelectorAll("footer button"));
     return [el.scrollWidth<=el.clientWidth+1,buttons.every(b=>b.scrollWidth<=b.clientWidth+1),
       // Firefox rounds viewport positions independently on stacked rows.
       // Compare the actual used CSS heights without rounding to whole pixels.
       new Set(buttons.map(b=>getComputedStyle(b).height)).size];
   });
   await cap("export-"+width);
   assert.deepEqual(geometry,[true,true,1],JSON.stringify(await dialog.evaluate(el=>
     Array.from(el.querySelectorAll("footer button")).map(b=>[b.innerText,b.clientWidth,b.getBoundingClientRect().height,getComputedStyle(b.parentElement).display]))));
 }
 await page.setViewportSize({width:1440,height:940});
 await page.evaluate(()=>document.documentElement.style.fontSize="");
 const exports={};
 for(const [name,format] of [["OpenAPI","openapi"],["AsyncAPI","asyncapi"]]){
   const download=page.waitForEvent("download");
   await b("Download "+name,dialog).click();
   const file=await download;
   assert.equal(file.suggestedFilename(),"orders."+format+".json");
   exports[format]=fs.readFileSync(await file.path());
 }
 await page.keyboard.press("Escape");
 await search.waitFor();
 assert.equal(await search.inputValue(),"invoicing");
 assert.ok(await b("Export contracts",dialog).evaluate(el=>el===document.activeElement));
 await b("Export contracts",dialog).press("Enter");
 await b("Done",dialog).press("Enter");
 await search.waitFor();
 assert.equal(await search.inputValue(),"invoicing");
 assert.ok(await b("Export contracts",dialog).evaluate(el=>el===document.activeElement));
 await page.keyboard.press("Escape");
 assert.deepEqual((await read()).integrations,[saved]);
 const download=page.waitForEvent("download",{timeout:120000});
 await b("Generate project").click();
 const output=unzipSync(fs.readFileSync(await (await download).path()));
 for(const service of ["orders","invoicing"]){
   const root="orders/services/"+service+"/integrations/";
   assert.deepEqual(JSON.parse(Buffer.from(output[root+"contracts.json"])).integrations,[saved]);
   if(service==="orders")for(const [format,bytes] of Object.entries(exports)){
     assert.deepEqual(Buffer.from(output[root+format+".json"]),bytes);
   }
   assert.ok(output[root+(runtime==="go"?"client.go":"client.js")]);
   const expected=runtime==="go"?["client.go","client_test.go"]:["client.js","client.d.ts","client.test.cjs"];
   if(service==="orders")expected.push(runtime==="go"?"senders.go":"senders.d.ts");
   const files=["contracts.json","openapi.json","asyncapi.json","README.md",...expected];
   assert.deepEqual(Object.keys(output).filter(p=>p.startsWith(root)).map(p=>p.slice(root.length)).sort(),files.sort());
   assert.ok(files.every(name=>ctx.preview.includes(name)));

 }
 await openSource(ctx,output);
 await b("Integrations").click();
 await b("Edit "+saved.id).click();
 await b("Map fields",dialog).click();
 await b("Delivery policy",dialog).click();
 await dialog.getByLabel("Enable delivery",{exact:true}).uncheck({force:true});
 await b("Review integration",dialog).click();
 assert.match(await dialog.innerText(),/Suggested port 3101/);
 assert.match(await dialog.innerText(),/Disable delivery/);
 await b("Save integration",dialog).click();
 // The in-process builder can still be reviewing sources when the click returns.
 await b("Review architecture").click({timeout:25000});
 await dialog.getByText(/Disable delivery/).first().waitFor({timeout:25000});
 await cap("source-review");
 const project=path.join(dir,"orders/project.kimepop.json");
 assert.equal(JSON.parse(fs.readFileSync(project)).integrations[0].enabled,true);
 await b("Save architecture",dialog).click();
 await dialog.getByText("Workspace updated.",{exact:true}).waitFor({timeout:60000});
 await b("Done",dialog).click();
 assert.equal(JSON.parse(fs.readFileSync(project)).integrations[0].enabled,false);
 for(const name of ["orders","invoicing"])
   assert.equal(JSON.parse(fs.readFileSync(path.join(dir,"orders/services",name,"integrations/contracts.json"))).integrations[0].enabled,false);
});
test("a rejected contract retains its draft, survives Escape and fits a narrow dialog",async t=>{
 const {page,b,dialog,choose,read,cap}=await open(t,"go",320);
 await page.evaluate(()=>document.documentElement.style.setProperty("font-size","200%","important"));
 await b("Integrations").press("Enter");
 await b("New integration",dialog).press("Enter");
 await choose("Source service","orders");
 await choose("Target service","invoicing");
 await choose("Protocol","Event");
 await dialog.getByLabel("Event topic").fill("orders.created");
 await cap("narrow");
 assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.querySelector(".body").scrollWidth<=d.querySelector(".body").clientWidth+1));
 await page.keyboard.press("Escape");
 await b("Keep editing").click();
 assert.equal(await dialog.getByLabel("Event topic").inputValue(),"orders.created");
 await page.keyboard.press("Escape");
 await b("Discard changes").click();
 assert.equal((await read()).integrations.length,0);
});

for(const [width,size] of [[320,32],[768,16],[1120,16],[1807,16]])test("review both contract owners at "+width+" with "+size+"px text",async t=>{
 const ctx=await open(t,"go",width);
 const {page,dialog,b,cap}=ctx;
 await page.setViewportSize({width,height:({320:740,768:900,1120:780,1807:1315})[width]});
 await page.evaluate(size=>document.documentElement.style.fontSize=size+"px",size);
 await b("Integrations").click();
 await b("New integration",dialog).click();
 await ctx.choose("Source service","orders");
 await ctx.choose("Target service","invoicing");
 await b("Map fields",dialog).press("Enter");
 await ctx.choose("Source for reference","code");
 await b("Delivery policy",dialog).press("Enter");
 await b("Review integration",dialog).press("Enter");
 const title=dialog.getByRole("heading",{name:"Generation review"});
 await title.evaluate(el=>el.scrollIntoView({block:"start"}));
 await cap("owner-review-"+width);
 assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).fontSize),size+"px");
 const overflow=await dialog.evaluate(el=>[el,...el.querySelectorAll(".body,.link-page,.link-section,.link-group,.link-value,footer")].filter(x=>x.scrollWidth>x.clientWidth+1).map(x=>x.className));
 assert.deepEqual(overflow,[]);
 await b("Back",dialog).press("Enter");
 await dialog.getByLabel("Enable delivery",{exact:true}).waitFor();
});

test("Node REST receipt validation preserves the draft and the reviewed type on both owners", {timeout: 240000}, async t => {
 const ctx=await open(t,"node");
 const {b,page,dialog,read,cap}=ctx;
 await configure(ctx,true);
 const original=(await read()).integrations[0];
 await b("Edit integration").click();
 await dialog.getByLabel("Contract version",{exact:true}).fill("2");
 await b("Map fields",dialog).click();
 await b("Delivery policy",dialog).click();
 const receipt=dialog.getByLabel("Receipt field",{exact:true});
 await receipt.fill("password");
 await b("Review integration",dialog).click();
 assert.match(await dialog.getByRole("alert").innerText(),/public receipt/);
 assert.deepEqual((await read()).integrations,[original]);
 assert.equal(await receipt.evaluate(el=>el===document.activeElement),true,"correct the invalid receipt in place");
 await receipt.fill("invoiceConfirmation");
 assert.equal(await dialog.getByRole("alert").isVisible(),false);
 for(const [width,size] of [[320,200],[768,100],[1440,100]]){
   await page.setViewportSize({width,height:800});
   await page.evaluate(size=>document.documentElement.style.fontSize=size+"%",size);
   await receipt.scrollIntoViewIfNeeded();
   assert.equal(await receipt.inputValue(),"invoiceConfirmation");
   assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   await cap("typed-response-"+width);
 }
 await b("Review integration",dialog).press("Enter");
 assert.match(await dialog.innerText(),/X-Kimepop-Receipt → invoiceConfirmation/);
 const impact=dialog.getByRole("list",{name:"Compatibility changes"});
 assert.equal(await impact.count(),1);
 assert.match(await impact.innerText(),/Receipt field.*invoiceConfirmation/);
 for(const width of [1440,768,320]){
   await page.setViewportSize({width,height:800});
   await page.evaluate(width=>document.documentElement.style.fontSize=width===320?"200%":"",width);
   await impact.scrollIntoViewIfNeeded();
   assert.ok(await impact.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   await cap("compatibility-"+width);
 }
 await b("Save integration",dialog).click();
 await page.reload();
 await page.locator(".architecture-stage").waitFor();
 const current=(await read()).integrations[0];
 assert.deepEqual(current,{...original,version:2,receiptField:"invoiceConfirmation"});
 const download=page.waitForEvent("download",{timeout:120000});
 await b("Generate project").click();
 const out=unzipSync(fs.readFileSync(await (await download).path()));
 for(const owner of ["orders","invoicing"]){
   const prefix="orders/services/"+owner+"/integrations/";
   const types=Buffer.from(out[prefix+"client.d.ts"]).toString();
   assert.match(types,/invoiceConfirmation: string;/);
   assert.equal(types.includes("Promise<Receipt_"),owner==="orders");
   assert.deepEqual(JSON.parse(Buffer.from(out[prefix+"contracts.json"])).integrations,[current]);
   const operation=JSON.parse(Buffer.from(out[prefix+"openapi.json"])).paths[current.path].post;
   assert.equal(operation.requestBody.content["application/json"].schema.anyOf[0]["x-receipt-field"],"invoiceConfirmation");
   assert.equal(operation.responses[201].headers["X-Kimepop-Receipt"].required,true);
   assert.deepEqual(operation.responses[200].content["application/json"].schema.required,["success","duplicate"]);
 }
});

test("a REST contract edit changes both Go owners and a proposal stays inert after generation", {
  timeout: 420000, skip: !process.env.KIMEPOP_GUI_TEST_GO,
}, async t => {
 const ctx=await open(t,"go");
 const {b,page,dialog,choose,read,dir,server}=ctx;
 const build=async()=>{
   const download=page.waitForEvent("download",{timeout:120000});
   await b("Generate project").click();
   const out=unzipSync(fs.readFileSync(await (await download).path()));
   await b("Close",page.getByRole("dialog",{name:"Project generated"})).click();
   return out;
 };
 await configure(ctx,true);
 const first=(await read()).integrations[0];
 assert.equal(first.protocol,"rest");
 const before=await build();
 await b("Edit integration").click();
 await dialog.getByLabel("Contract version",{exact:true}).fill("2");
 await b("Map fields",dialog).click();
 await choose("Transform reference","Lowercase");
 await b("Delivery policy",dialog).click();
 await dialog.getByLabel("Receipt field",{exact:true}).fill("invoiceConfirmation");
 await b("Review integration",dialog).click();
 assert.match(await dialog.innerText(),/invoiceConfirmation/);
 assert.match(await dialog.innerText(),/v1 → v2/);
 await ctx.cap("version-review");
 await b("Save integration",dialog).click();
 await page.reload();
 await page.locator(".architecture-stage").waitFor();
 const current=(await read()).integrations[0];
 assert.equal(current.id,first.id);
 assert.equal(current.version,2);
 assert.equal(current.receiptField,"invoiceConfirmation");
 assert.equal(current.mappings[0].transform,"lowercase");
 const side=page.getByRole("complementary",{name:"Architecture inspector"});
 await b("Contract impact",side).click();
 await b("Trace invoice.reference",side).press("Enter");
 const impact=side.locator(".impact-evidence");
 await impact.getByText(/Direct · 1/).waitFor();
 assert.match(await impact.innerText(),/orders/);
 await ctx.cap("mapped-impact");
 await b("Trace invoice.memo",side).press("Enter");
 await impact.getByText(/Direct · 0/).waitFor();
 assert.doesNotMatch(await impact.innerText(),/orders · \/api/);
 await ctx.cap("unmapped-impact");
 await page.goBack();
 await impact.getByText(/Direct · 1/).waitFor();
 await b("Return to architecture",side).press("Enter");
 const revised=await build();
 for(const owner of ["orders","invoicing"]){
   const prefix="orders/services/"+owner+"/integrations/";
   for(const file of ["client.go","client_test.go","contracts.json"]){
     assert.ok(before[prefix+file]&&revised[prefix+file]);
     assert.notDeepEqual(before[prefix+file],revised[prefix+file],owner+" "+file);
   }
   assert.match(Buffer.from(revised[prefix+"client.go"]).toString(),/const Version_\w+ = 2/);
   assert.match(Buffer.from(revised[prefix+"client_test.go"]).toString(),/"transform":"lowercase"/);
   assert.deepEqual(JSON.parse(Buffer.from(revised[prefix+"contracts.json"])).integrations,[current]);
 }
 await b("Select orders").press("Enter");
 await b("Connect services").press("Enter");
 await choose("Target","invoicing");
 await dialog.getByLabel("Contract or topic").fill("proposed.billing");
 await b("Save to draft").press("Enter");
 assert.equal((await read()).relations.at(-1).proposal,true);
 const proposed=await build();
 assert.deepEqual(Object.keys(proposed).sort(),Object.keys(revised).sort());
 for(const name of Object.keys(revised)){
   if(name.startsWith("orders/services/"))assert.deepEqual(proposed[name],revised[name],name);
 }
 assert.deepEqual(JSON.parse(Buffer.from(proposed["orders/project.kimepop.json"])).integrations,[current]);
 await page.close();
 await new Promise(resolve=>server.close(resolve));
 await require("../fixtures/generated-pair.cjs")(t,dir,proposed,current);
});

for(const runtime of ["go","node"])test(runtime+" imports an OpenAPI request into a reviewed service link without importing its credentials", {timeout:240000},async t=>{
 const ctx=await open(t,runtime);
 const {b,page,dialog,read,cap,choose}=ctx;
 const route="/receiving/v2/invoices";
 const request={type:"object","x-target":"invoicing","x-required-permission":"invoice:create","x-enabled":true,
   properties:{reference:{type:"string",example:"sample text only"},quantity:{type:"integer"}},required:["reference","quantity"]};
 const schema={oneOf:[{...request,"x-version":4},{...request,"x-version":5}]};
 const api={openapi:"3.0.3",info:{title:"Incoming",version:"5.0"},
   paths:{[route]:{post:{requestBody:{content:{"application/json":{schema}}},responses:{201:{description:"Created"}}}}},
   security:[{bearer:[]}],components:{securitySchemes:{bearer:{type:"http",scheme:"bearer"}}},
   servers:[{url:"https://ignored.invalid"}]};
 const file={name:"incoming.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(api))};
 await b("Integrations").click();
 await b("New integration",dialog).click();
 await choose("Source service","orders");
 await choose("Target service","invoicing");
 const prior=await read();
 await b("Import OpenAPI",dialog).press("Enter");
 await dialog.getByRole("heading",{name:"Import OpenAPI",exact:true}).waitFor();
 const upload=dialog.locator('input[type=file]');
 await upload.setInputFiles({...file,buffer:Buffer.from("{")});
 await dialog.getByRole("alert").filter({hasText:/JSON/}).waitFor();
 assert.equal(await b("Use request",dialog).isEnabled(),false);
 await chooseLocalJSON(t,page,b("Choose file",dialog),upload,file.name,file.buffer);
 await dialog.getByText("incoming.json",{exact:true}).waitFor();
 await dialog.getByRole("button",{name:/^Request ·/}).waitFor();
 assert.equal(await b("Use request",dialog).isEnabled(),false);
 await choose("Request","2 · POST "+route+" · v5");
 assert.equal(await dialog.getByRole("alert").count(),0);
 assert.ok((await dialog.innerText()).includes("invoice:create"));
 await cap("openapi-request");
 await b("Remove file",dialog).press("Enter");
 assert.equal(await b("Use request",dialog).isEnabled(),false);
 await page.keyboard.press("Escape");
 await b("Import OpenAPI",dialog).waitFor();
 assert.equal(await b("Import OpenAPI",dialog).evaluate(el=>el===document.activeElement),true);
 assert.deepEqual(await read(),prior);
 await b("Import OpenAPI",dialog).press("Enter");
 await chooseLocalJSON(t,page,b("Choose file",dialog),upload,file.name,file.buffer);
 await choose("Request","2 · POST "+route+" · v5");
 await b("Cancel",dialog).press("Enter");
 await b("Import OpenAPI",dialog).waitFor();
 assert.ok(await b("Import OpenAPI",dialog).evaluate(el=>el===document.activeElement));
 assert.deepEqual(await read(),prior);
 await b("Import OpenAPI",dialog).click();
 assert.equal(await upload.evaluate(el=>el.files.length),0);
 assert.equal(await b("Use request",dialog).isEnabled(),false);
 await upload.setInputFiles(file);
 await choose("Request","2 · POST "+route+" · v5");
 for(const width of [768,320]) {
   await page.setViewportSize({width,height:710});
   await page.evaluate(s=>document.documentElement.style.fontSize=s+"%",width===320?200:100);
   await page.emulateMedia({forcedColors:width===320?"active":"none"});
   await b("Use request",dialog).focus();
   await b("Use request",dialog).scrollIntoViewIfNeeded();
   assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   assert.ok(await b("Use request",dialog).evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}));
   await cap("openapi-"+width);
 }
 await b("Use request",dialog).press("Enter");
 await page.setViewportSize({width:1440,height:940});
 await page.evaluate(()=>document.documentElement.style.fontSize="");
 await page.emulateMedia({forcedColors:"none"});
 await b("Delivery policy",dialog).click();
 await dialog.getByRole("alert").filter({hasText:/reference/}).waitFor();
 await choose("Source for reference","code");
 await b("Delivery policy",dialog).click();
 await dialog.getByRole("alert").filter({hasText:/quantity/}).waitFor();
 await choose("Source for quantity","count");
 await b("Back",dialog).click();
 assert.match(await dialog.innerText(),/OpenAPI/);
 const version=dialog.getByLabel("Contract version",{exact:true});
 await version.fill("0");
 await b("Map fields",dialog).click();
 await dialog.getByRole("alert").filter({hasText:/version/}).waitFor();
 assert.equal(await version.evaluate(el=>document.activeElement===el),true);
 await version.fill("5");
 assert.equal(await dialog.getByRole("alert").count(),0);
 await b("Map fields",dialog).click();
 await b("Delivery policy",dialog).click();
 assert.equal(await dialog.getByLabel("Enable delivery",{exact:true}).isChecked(),false);
 await b("Review integration",dialog).click();
 assert.match(await dialog.innerText(),/receiving\/v2\/invoices/);
 await cap("openapi-review");
 assert.deepEqual(await read(),prior);
 await b("Save integration",dialog).click();
 await b("Edit integration").waitFor();
 const link=(await read()).integrations[0];
 assert.equal(link.path,route);assert.equal(link.version,5);assert.equal(link.enabled,false);
 assert.equal(link.permission,"invoice:create");
 assert.deepEqual(link.mappings.map(v=>[v.to,v.required]),[["reference",true],["quantity",true]]);
 assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/incoming\.json|ignored\.invalid|sample text only/);
 await page.reload();
 await b("Edit integration").waitFor();
 assert.deepEqual((await read()).integrations,[link]);
 const download=page.waitForEvent("download",{timeout:120000});
 await b("Generate project").click();
 const output=unzipSync(fs.readFileSync(await (await download).path()));
 for(const owner of ["orders","invoicing"]){
   const base="orders/services/"+owner+"/integrations/";
   assert.deepEqual(JSON.parse(Buffer.from(output[base+"contracts.json"])).integrations,[link]);
   const op=JSON.parse(Buffer.from(output[base+"openapi.json"])).paths[route].post;
   const body=op.requestBody.content["application/json"].schema.anyOf[0];
   assert.equal(body["x-version"],5);assert.equal(body["x-enabled"],false);
   assert.deepEqual(body.required,["reference","quantity"]);
 }
 await openSource(ctx,output);
 await b("Integrations").click();
 await b("Edit "+link.id).click();
 await b("Import OpenAPI",dialog).click();
 const revised={...api,paths:{[route]:{post:{...api.paths[route].post,requestBody:{content:{
   "application/json":{schema:{...request,"x-version":6}}
 }}}}}};
 await upload.setInputFiles({...file,buffer:Buffer.from(JSON.stringify(revised))});
 await b("Use request",dialog).click();
 await b("Delivery policy",dialog).click();
 await b("Review integration",dialog).click();
 assert.match(await dialog.innerText(),/Version 6/);
 await b("Save integration",dialog).click();
 await b("Review architecture").click();
 const project=path.join(ctx.dir,"orders/project.kimepop.json");
 const disk=()=>JSON.parse(fs.readFileSync(project)).integrations;
 assert.deepEqual(disk(),[link]);
 await b("Save architecture",dialog).click();
 await dialog.getByText("Workspace updated.",{exact:true}).waitFor({timeout:60000});
 await cap("openapi-existing");
 await b("Done",dialog).click();
 assert.deepEqual(disk(),[{...link,version:6}]);
 for(const owner of ["orders","invoicing"]){
   const files=path.join(ctx.dir,"orders/services",owner,"integrations");
   const raw=fs.readFileSync(path.join(files,"openapi.json"),"utf8");
   assert.doesNotMatch(raw,/sample text only|ignored\.invalid|incoming\.json/);
   const schema=JSON.parse(raw).paths[route].post.requestBody.content["application/json"].schema.anyOf[0];
   assert.equal(schema["x-version"],6);
   assert.equal(schema["x-enabled"],false);
   assert.deepEqual(JSON.parse(fs.readFileSync(path.join(files,"contracts.json"))).integrations,disk());
 }
});

for(const runtime of ["node","go"])test(runtime+" nested REST contract saves a required receiving parent ID and generates both owners",async t=>{
 const {page,b,dialog,choose,read,cap}=await open(t,runtime,1300,"nested");
 await b("Integrations").click();
 await b("New integration",dialog).click();
 await choose("Source service","orders");
 await choose("Target service","invoicing");
 await choose("Target module","invoice/entry");
 assert.equal(await dialog.getByLabel("Collection path").inputValue(),"/api/v1/invoices/entries");
 await b("Map fields",dialog).click();
 await choose("Source for reference","code");
 await b("Delivery policy",dialog).click();
 assert.match(await dialog.getByRole("alert").innerText(),/parent ID/);
 await choose("Source for invoice","invoiceKey");
 assert.ok(await dialog.getByRole("button",{name:/^Transform invoice ·/}).isDisabled());
 await cap("nested-parent");
 await b("Delivery policy",dialog).click();
 await dialog.getByLabel("Enable delivery",{exact:true}).check({force:true});
 await b("Review integration",dialog).click();
 await b("Save integration",dialog).click();
 assert.deepEqual((await page.locator("dialog[open] [role=alert]").allTextContents()).filter(Boolean),[]);
 await page.locator("dialog[open]").waitFor({state:"detached"});
 await b("Edit integration").waitFor();
 await page.reload();
 await b("Integrations").waitFor();
 const saved=(await read()).integrations[0];
 assert.equal(saved.targetModule,"invoice/entry");
 assert.deepEqual(saved.mappings.find(m=>m.to==="invoice"),{from:"invoiceKey",to:"invoice",required:true,type:"string",transform:"copy"});
 const download=page.waitForEvent("download",{timeout:120000});
 await b("Generate project").click();
 const files=unzipSync(fs.readFileSync(await (await download).path()));
 for(const service of ["orders","invoicing"]){
   const dir="orders/services/"+service+"/integrations/";
   assert.deepEqual(JSON.parse(Buffer.from(files[dir+"contracts.json"])).integrations,[saved]);
 }
});

for (const runtime of ["go","node"]) test(runtime+" saves a named message queue with one receiver",async t=>{
 const ctx=await open(t,runtime,1120,true);
 const {page,b,choose,dialog,read,cap}=ctx;
 await b("Integrations").click();
 await b("New integration",dialog).click();
 await choose("Source service","orders");
 await choose("Target service","invoicing");
 await choose("Protocol","Message queue");
 await b("Map fields",dialog).press("Enter");
 assert.match(await dialog.getByRole("alert").innerText(),/queue name/i);
 const name=dialog.getByLabel("Queue name",{exact:true});
 assert.ok(await name.evaluate(el=>el===document.activeElement));
 await name.fill("invoice.work");
 await cap("queue");
 await b("Map fields",dialog).press("Enter");
 await choose("Source for reference","code");
 await b("Delivery policy",dialog).press("Enter");
 await choose("Sender authentication","OAuth client credentials");
 await b("Review integration",dialog).press("Enter");
 assert.match(await dialog.innerText(),/invoice\.work/);
 await b("Save integration",dialog).click();
 await page.locator("dialog[open]").waitFor({state:"detached"});
 const link=(await read()).integrations[0];
 assert.equal(link.protocol,"queue");
 assert.equal(link.topic,"invoice.work");
 assert.equal(link.clientCredentials,true);
 await b("Edit integration").click();
 assert.equal(await name.inputValue(),"invoice.work");
});

test("a received create triggers only the selected follow-up contract",async t=>{
 const ctx=await open(t,"go",1120);
 const {page,b,choose,dialog,read,cap}=ctx;
 await configure(ctx,true);
 const [parent]=(await read()).integrations;
 await b("Integrations").click();
 await b("New integration",dialog).click();
 await choose("Source service","invoicing");
 await choose("Target service","orders");
 await choose("Protocol","Message queue");
 await dialog.getByLabel("Queue name").fill("invoice.confirmed");
 await choose("Create trigger",parent.id+" · v1");
 await cap("follow-up");
 await b("Map fields",dialog).press("Enter");
 await choose("Source for code","reference");
 await b("Delivery policy",dialog).press("Enter");
 await dialog.getByLabel("Enable delivery",{exact:true}).check({force:true});
 await b("Review integration",dialog).press("Enter");
 assert.match(await dialog.innerText(),/After receiving/);
 await b("Save integration",dialog).click();
 await page.locator("dialog[open]").waitFor({state:"detached"});
 const next=(await read()).integrations.find(l=>l.id!==parent.id);
 assert.equal(next.afterDelivery,parent.id+"@1");
});

test("the designer pins a compensation to the original contract version",async t=>{
 const ctx=await open(t,"go",1120,true);
 const {page,b,choose,dialog,read,cap}=ctx;
 await configure(ctx,false);
 const [parent]=(await read()).integrations;
 await b("Integrations").click();
 await b("New integration",dialog).click();
 await choose("Source service","orders");
 await choose("Target service","invoicing");
 await choose("Trigger","changeStatus");
 await choose("When status changes","held → failed");
 await choose("Protocol","Event");
 await dialog.getByLabel("Event topic").fill("invoice.reversed");
 await choose("Compensates",parent.id+" · v1");
 await cap("compensate");
 await b("Map fields",dialog).click();
 await choose("Source for reference","code");
 await choose("Transform reference","Uppercase");
 await choose("Source for quantity","count");
 await b("Delivery policy",dialog).press("Enter");
 await b("Review integration",dialog).press("Enter");
 assert.match(await dialog.innerText(),/Compensates/);
 await b("Save integration",dialog).click();
 await page.locator("dialog[open]").waitFor({state:"detached"});
 assert.equal((await read()).integrations.find(l=>l.id!==parent.id).compensates,parent.id+"@1");
});

test("the designer synchronizes creates and updates into versioned snapshots",async t=>{
 const ctx=await open(t,"go",1120,"sync");
 const {page,b,choose,dialog,read,cap}=ctx;
 await b("Integrations").click();
 await b("New integration",dialog).click();
 await choose("Source service","orders");
 await choose("Target service","invoicing");
 await choose("Protocol","Event");
 await dialog.getByLabel("Event topic").fill("order.state");
 await dialog.getByLabel("Synchronize creates and updates",{exact:true}).check();
 await b("Map fields",dialog).press("Enter");
 await choose("Source for reference","code");
 await cap("sync");
 assert.match(await dialog.innerText(),/sourceStream/);
 assert.equal(await dialog.getByRole("button",{name:/^Source for sourceSequence/}).count(),0);
 await b("Delivery policy",dialog).press("Enter");
 await dialog.getByLabel("Enable delivery",{exact:true}).check({force:true});
 await b("Review integration",dialog).press("Enter");
 assert.match(await dialog.innerText(),/Versioned snapshots/);
 await b("Save integration",dialog).click();
 await page.locator("dialog[open]").waitFor({state:"detached"});
 const [link]=(await read()).integrations;
 assert.equal(link.synchronize,true);
 assert.equal(link.ordered,true);
 assert.deepEqual(link.mappings.map(m=>m.to),["reference"]);
});

test("external webhook review names the contract owner and isolates credentials",async t=>{
 const ctx=await open(t,"node",1120);
 const {page,b,choose,dialog,read,cap}=ctx;
 await b("Integrations").click();
 await b("New integration",dialog).click();
 await choose("Source service","orders");
 await choose("Target service","invoicing");
 await choose("Protocol","Webhook");
 await choose("Webhook receiver","External system");
 await b("Map fields",dialog).press("Enter");
 await choose("Source for reference","code");
 await b("Delivery policy",dialog).press("Enter");
 await b("Review integration",dialog).press("Enter");
 const review=await dialog.innerText();
 assert.match(review,/External system/);
 assert.match(review,/Contract owner/);
 assert.match(review,/KIMEPOP_EXTERNAL_/);
 await cap("external");
 await b("Save integration",dialog).click();
 await page.locator("dialog[open]").waitFor({state:"detached"});
 const [link]=(await read()).integrations;
 assert.equal(link.externalWebhook,true);
 assert.equal(link.enabled,false);
 assert.doesNotMatch(JSON.stringify(link),/:\/\//);
});
