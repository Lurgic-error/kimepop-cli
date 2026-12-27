const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const host = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");

async function open(t, design, view = "overview") {
  const server = await host({port:"0",chooseFolder:null});
  t.after(()=>server.close());
  const browser = await browserType.launch();
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:960}, reducedMotion:"reduce"});
  page.setDefaultTimeout(8500);
  const errors = [];
  page.on("pageerror",(err)=>errors.push(err.message));
  const origin = "http://127.0.0.1:"+server.address().port;
  if(design) await page.addInitScript(d=>{
    if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  },design);
  await page.goto(origin+"/?view="+view);
  await page.locator("#editor h1").waitFor();
  const button = (name,base=page)=>base.getByRole("button",{name,exact:true}).first();
  const capture = async name=>{
    if(process.env.KP_EVIDENCE) await page.screenshot({path:path.join(process.env.KP_EVIDENCE,"canvas-"+name+".png")});
  };
  return {page,button,origin,errors,capture};
}
test("a developer can find Business rules on the same module as Workflows",async t=>{
  const {page,button}=await open(t,null,"module-config&module=product");
  await button("Workflows").waitFor();
  assert.equal(await button("Business rules").count(),1);
  await button("Business rules").press("Enter");
  await page.waitForURL(/view=rules&module=product/);
  await page.getByRole("heading",{name:"Business rules",exact:true}).first().waitFor();
});

test("architecture is independent of service names, survives refresh and links back to modules", async t=>{
  const {starter}=await import("../../gui/web/design.mjs");
  const d=starter();d.modules[1].service="taxonomy";d.modules[2].service="partners";
  const {page,button,capture,errors}=await open(t,d);
  assert.equal(await button("Architecture").count(),1);
  await button("Architecture").click();
  await page.locator(".architecture-stage").waitFor();
  assert.equal(await page.locator(".arch-node").count(),3);
  await capture("initial");
  await button("Project details").press("Enter");
  const dialog=page.locator("dialog[open]").last();
  await dialog.getByLabel("Project name",{exact:true}).fill("Distribution");
  await button("Save details",dialog).click();
  const draft=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("kimepop.design.1")));
  const saved=await draft();
  assert.equal(saved.architecture.project.name,"Distribution");
  assert.equal(saved.name,"inventory-api");
  await page.reload();await page.locator(".architecture-stage").waitFor();
  assert.equal((await draft()).architecture.project.id,saved.architecture.project.id);
  await button("Expand partners").press("Enter");
  await button("Open module supplier").click();
  await page.waitForURL(/view=module&module=supplier/);
  await page.goBack();
  await page.locator(".architecture-stage").waitFor();
  assert.deepEqual(errors,[]);
});

test("a design larger than localStorage survives close and reopen with the last field intact",async t=>{
 const {page,button}=await open(t);
 const fields=Array.from({length:100},(_,i)=>({name:"column"+i,type:"string",arg:"",array:false,required:false}));
 const large={version:1,name:"large-demo",database:"sqlite",nodeDatabase:"sqlite",runtime:"go",enterprise:false,
   modules:Array.from({length:1000},(_,i)=>({name:"item"+i,domain:"",statuses:[],fields,...(i<10?{}:{service:"domain-"+Math.floor(i/10)})}))};
 await page.locator("#upload").setInputFiles({name:"large.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(large))});
 await button("Open design",page.locator("dialog[open]")).click();
 await page.waitForFunction(()=>document.title.includes("large-demo"));
 await page.locator(".draft-state").filter({hasText:"Saved locally"}).waitFor();
 await page.reload();
 await page.locator("#editor h1").waitFor();
 const download=page.waitForEvent("download");
 await button("Save design",page.locator("#top")).click();
 const result=JSON.parse(fs.readFileSync(await(await download).path(),"utf8"));
 assert.equal(result.name,large.name);
 assert.deepEqual(result.modules,large.modules);
});

test("large unique schemas survive architecture edits, library changes and portable export", async t=>{
 const {page,button,errors}=await open(t);
 page.setDefaultTimeout(30000);
 const design={version:1,name:"wide-collection",database:"sqlite",nodeDatabase:"sqlite",runtime:"go",enterprise:false,
   modules:Array.from({length:1000},(_,i)=>({name:"entity"+i,domain:"",statuses:[],
     fields:Array.from({length:100},(_,j)=>({name:"entity"+i+"Value"+j,type:"string",arg:"",array:false,required:j%2===0})),
     ...(i<10?{}:{service:"domain-"+Math.floor(i/10)})}))};
 const choose=page.waitForEvent("filechooser");
 await button("Open design",page.locator("#top")).click();
 await (await choose).setFiles({name:"wide.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(design))});
 await button("Open design",page.locator("dialog[open]")).click();
 await page.waitForFunction(()=>document.title.includes("wide-collection"));
 const saved=page.locator(".draft-state").filter({hasText:"Saved locally"});
 await saved.waitFor({timeout:10000});
 await button("Architecture").click();
 await page.locator(".architecture-stage").waitFor();
 await saved.waitFor();
 await button("Project details").click();
 await page.getByLabel("Project name",{exact:true}).fill("Field research");
 await button("Save details").click();
 await saved.waitFor();
 await page.reload();
 await page.locator(".architecture-stage").waitFor();
 await page.locator("#top").getByText("Field research",{exact:true}).first().waitFor();
 await saved.waitFor();
 const downloading=page.waitForEvent("download");
 await button("Save design",page.locator("#top")).click();
 const file=await (await downloading).path();
 const {readDesign}=await import("../../gui/web/design.mjs");
 const result=readDesign(fs.readFileSync(file,"utf8"));
 assert.equal(result.name,"wide-collection");
 assert.equal(result.architecture.project.name,"Field research");
 assert.equal(result.architecture.resources.length,1000);
 assert.ok(result.architecture.resources[999].fields.entity999Value99);
 assert.deepEqual(result.modules,design.modules);
 assert.deepEqual(errors,[]);
});

test("an earlier checkout server without optional map tools still opens Schema and preserves the portable draft", async t => {
  const server=await host({port:"0",chooseFolder:null});
  t.after(()=>server.close());
  const browser=await browserType.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route("**/architecture.js",route=>route.fulfill({status:404,body:""}));
  const errors=[];
  page.on("pageerror",e=>errors.push(e.name));
  await page.goto("http://127.0.0.1:"+server.address().port+"/?view=schema");
  await page.locator(".schema-panel").waitFor({timeout:4500});
  assert.equal(await page.locator(".map-frame").count(),0);
  await page.getByRole("button",{name:"Fields",exact:true}).first().click();
  await page.locator("#preview").getByText("inventory-api",{exact:false}).first().waitFor({timeout:4500});
  assert.deepEqual(errors,[]);
});
test("both field editors accept the 65th root field and enforce the full nested budget",async t=>{
 const {starter}=await import("../../gui/web/design.mjs");
 const d=starter();
 const fields=n=>Array.from({length:n},(_,i)=>({name:"attribute"+i,type:"string",arg:"",array:false,required:false}));
 d.modules[0].fields=fields(64);
 d.modules[1].fields=[...fields(191),{name:"details",type:"object",arg:"",array:false,required:false,properties:fields(64)}];
 const {page,button,errors}=await open(t,d,"schema");
 await button("Add field to product").waitFor();
 assert.equal(await button("Add field to product").isEnabled(),true);
 assert.equal(await button("Add field to category").isEnabled(),false);
 await button("Add field to product").press("Enter");
 await page.getByLabel("Field name",{exact:true}).fill("warehouse");
 await button("Done").click();
 await button("Fields").click();
 await button("Add field").click();
 await page.getByLabel("Field name 66",{exact:true}).fill("region");
 await page.reload();
 await page.getByLabel("Field name 66",{exact:true}).waitFor();
 assert.equal(await page.getByLabel("Field name 65",{exact:true}).inputValue(),"warehouse");
 assert.equal(await page.getByLabel("Field name 66",{exact:true}).inputValue(),"region");
 assert.deepEqual(errors,[]);
});

test("late compressed writes never replace newer designs and over-budget snapshots stay recoverable",async t=>{
 const {page,errors}=await open(t);
 const result=await page.evaluate(async()=>{
   const {draftStore,unpackDraft}=await import("/drafts.js");
   const {starter}=await import("/design.mjs");
   const key="test.draft";
   const store=await draftStore(key);
   const d=starter();
   d.modules=Array.from({length:400},(_,i)=>({name:"item"+i,domain:"",statuses:[],fields:Array.from({length:100},(_,j)=>({name:"attr"+i+"x"+j,type:"string",arg:"",required:false,array:false}))}));
   const prior=store.store(d);
   const small=starter();
   const next=await store.store(small);
   const stale=await prior;
   const other=store.store(d);
   localStorage.setItem(key,JSON.stringify({...small,name:"different-tab"}));
   const conflict=await other;
   const kept=JSON.parse(localStorage.getItem(key)).name;
   const invalid=[];
   for (const size of [-1,1,16*1024*1024+1]){
     const value=JSON.stringify({packed:2,index:{name:d.name,runtime:d.runtime,count:d.modules.length},size,data:"invalid"});
     try{await unpackDraft(value);invalid.push(false)}catch{invalid.push(true)}
   }
   return {next,stale,conflict,kept,invalid};
 });
 assert.deepEqual(result,{next:"saved",stale:"superseded",conflict:"conflict",kept:"different-tab",invalid:[true,true,true]});
 assert.deepEqual(errors,[]);
});

test("a thousand modules stay reachable without mounting a thousand rows, including Back and keyboard travel", async t=>{
 const modules=Array.from({length:1000},(_,i)=>({name:"item"+i,domain:"",statuses:[],fields:[
    {name:"title",type:"string",required:true,array:false,arg:""}],
    ...(i<10?{}:{service:"domain-"+Math.floor(i/10)})}));
 const design={version:1,name:"large-demo",database:"sqlite",nodeDatabase:"sqlite",runtime:"go",enterprise:false,modules};
 const {page,button,origin,errors,capture}=await open(t,design,"modules");
 const editor=page.locator("#editor");
 const search=editor.getByRole("textbox",{name:"Search modules"});
 const result=id=>button("View module item"+id,editor);
 await result(0).waitFor();
 const bounds=async name=>{
   const state=await page.evaluate(()=>({
    mounted:document.querySelectorAll("#editor .wb-list button").length,
    shortcuts:document.querySelectorAll("#rail .shortcut-list button").length,
    over:Math.max(0,document.documentElement.scrollWidth-innerWidth,document.querySelector("#editor").scrollWidth-document.querySelector("#editor").clientWidth),
    shell:document.scrollingElement.scrollTop
   }));
   t.diagnostic(name+" "+JSON.stringify(state));
   assert.ok(state.mounted>0&&state.mounted<=100,name+" mounts only the visible rows and a buffer");
   assert.ok(state.shortcuts<=5);
   assert.equal(state.shell,0);
   assert.ok(state.over<=1);
 };
 const focused=async item=>{
   await item.and(page.locator(":focus")).waitFor();
   await page.waitForFunction(()=>{const target=document.activeElement.getBoundingClientRect(),main=document.querySelector("#editor").getBoundingClientRect();
     return target.top>=main.top-2&&target.bottom<=main.bottom+2;});
 };
 await bounds("first");
 await capture("directory-first");
 await search.press("ArrowDown");
 await focused(result(0));
 await page.keyboard.press("End");
 await focused(result(999));
 await bounds("last by keyboard");
 await page.keyboard.press("Home");
 await focused(result(0));
 await editor.evaluate(n=>n.scrollTop=n.scrollHeight);
 await result(999).waitFor();
 await result(998).click();
 await page.waitForURL(/view=module&module=item998/);
 await page.goBack();
 await focused(result(998));
 await bounds("return");
 await capture("directory-return");
 await search.fill("domain-9");
 await search.press("ArrowDown");
 await focused(result(90));
 await page.keyboard.press("End");
 await focused(result(999));
 await page.keyboard.press("Enter");
 await page.waitForURL(/view=module&module=item999/);
 await page.goBack();
 await focused(result(999));
 assert.equal(await search.inputValue(),"domain-9");
 await search.fill("has-no-match");
 await editor.getByText("No modules match this search.",{exact:true}).waitFor();
 await search.press("Escape");
 await result(0).waitFor();
 await page.setViewportSize({width:768,height:900});
 await page.emulateMedia({colorScheme:"dark"});
 await page.waitForTimeout(150);
 await bounds("tablet");
 await capture("directory-tablet");
 await page.setViewportSize({width:320,height:720});
 await page.evaluate(()=>document.documentElement.style.fontSize="200%");
 await search.fill("item");
 await search.press("ArrowDown");
 await page.keyboard.press("End");
 await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
 await focused(result(999));
 await bounds("narrow");
 await capture("directory-narrow");
 await page.setViewportSize({width:1440,height:960});
 await page.goto(origin+"/?view=overview");
 await button("View service large-demo",editor).waitFor();
 await bounds("project structure");
 await editor.evaluate(n=>n.scrollTop=n.scrollHeight);
 await button("View service domain-99",editor).waitFor();
 await result(995).click();
 await page.waitForURL(/view=module&module=item995/);
 await page.goBack();
 await focused(result(995));
 await bounds("structure return");
 await capture("structure-return");
 assert.deepEqual(errors,[]);
});

test("service detail searches the entire owner and restores a middle row across variable heights", async t=>{
 const modules=Array.from({length:240},(_,i)=>({name:"account"+i+(i%5===0?"_with_a_long_module_title_for_details":""),
   domain:"",statuses:[],fields:[{name:"label",type:"string",required:true,array:false,arg:""}]}));
 const design={version:1,name:"ledger",database:"sqlite",nodeDatabase:"sqlite",runtime:"node",enterprise:false,modules};
 const {page,button,origin,errors,capture}=await open(t,design,"service&owner=ledger");
 const editor=page.locator("#editor");
 const result=i=>button("View module "+modules[i].name,editor);
 await result(0).waitFor();
 const n=await editor.locator(".wb-list button").count();
 t.diagnostic("Service mounted "+n+" of "+modules.length+" rows");
 assert.ok(n<=100);
 const search=editor.getByRole("textbox",{name:"Search modules"});
 await search.fill("account238");
 await result(238).click();
 await page.goBack();
 await result(238).and(page.locator(":focus")).waitFor();
 assert.equal(await search.inputValue(),"account238");
 await search.press("Escape");
 await search.press("ArrowDown");
 await page.keyboard.press("PageDown");
 await page.waitForFunction(()=>Number(document.activeElement.closest('[role="listitem"]')?.getAttribute("aria-posinset"))>1);
 await editor.evaluate(n=>n.scrollTop=n.scrollHeight*.52);
 const middle=editor.locator('.wb-page button');
 await page.waitForFunction(()=>[...document.querySelectorAll(".wb-page button")].some(b=>{
   const r=b.getBoundingClientRect();return r.top>innerHeight*.33&&r.bottom<innerHeight*.66;
 }));
 // Let measurements settle before selecting a pointer target.
 await page.waitForFunction(()=>{
   const e=document.querySelector("#editor");
   const value=[e.scrollHeight,e.scrollTop].join("/");
   const stable=e.dataset.position===value;
   e.dataset.position=value;
   return stable;
 });
 const point=await middle.evaluateAll(nodes=>{
   const target=nodes.find(b=>{const r=b.getBoundingClientRect();return r.top>innerHeight*.33&&r.bottom<innerHeight*.66;});
   return {name:target.querySelector("strong").textContent,y:target.getBoundingClientRect().top,
     top:document.querySelector("#editor").scrollTop};
 });
 const row=button("View module "+point.name,editor);
 // Locator.click can scroll a virtual row to the centre before dispatching
 // mousedown. Click the actual point and compare the position at activation.
 await row.evaluate(b=>b.addEventListener("mousedown",()=>{
   sessionStorage.setItem("test-activation",JSON.stringify({y:b.getBoundingClientRect().y,top:b.closest("#editor").scrollTop}));
 },{once:true}));
 const target=await row.boundingBox();
 await page.mouse.click(target.x+target.width/2,target.y+target.height/2);
 await page.waitForURL(new RegExp("view=module&module="+point.name));
 await page.goBack();
 await row.and(page.locator(":focus")).waitFor();
 const box=await row.boundingBox();
 const activation=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("test-activation")));
 t.diagnostic("Back "+JSON.stringify({activation,after:{y:box.y,top:await editor.evaluate(n=>n.scrollTop)}}));
 assert.ok(Math.abs(box.y-activation.y)<3,"a middle row must keep its position");
 await capture("service-return");
 await page.goto(origin+"/?view=modules");
 await page.setViewportSize({width:320,height:680});
 await page.emulateMedia({forcedColors:"active",reducedMotion:"reduce"});
 await page.evaluate(()=>document.documentElement.style.fontSize="200%");
 await search.fill("account");
 await search.press("ArrowDown");
 await page.keyboard.press("End");
 await result(239).and(page.locator(":focus")).waitFor();
 await page.keyboard.press("ArrowUp");
 await result(238).and(page.locator(":focus")).waitFor();
 await capture("forced-last");
 const forced=await result(238).evaluate(button=>{
   const item=button.closest('[role="listitem"]'),group=item.parentElement;
   return {active:matchMedia("(forced-colors:active)").matches,
     separation:item.getBoundingClientRect().top-item.previousElementSibling.getBoundingClientRect().bottom,
     line:getComputedStyle(group).backgroundColor,fill:getComputedStyle(item).backgroundColor};
 });
 t.diagnostic("Row separator "+JSON.stringify(forced));
 assert.ok(Math.abs(forced.separation-1)<.1);
 if(forced.active)assert.notEqual(forced.line,forced.fill,"Keep the full-width divider visible in forced colors");
 assert.ok(await editor.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
 assert.deepEqual(errors,[]);
});

test("project structure folds individual owners and submodules without changing the design or losing Back",async t=>{
 const field={name:"label",type:"string",required:true,array:false,arg:""};
 const make=(name,service)=>({name,domain:"",statuses:[],fields:[field],...(service?{service}:{})});
 const d={version:1,name:"inventory",database:"sqlite",nodeDatabase:"sqlite",runtime:"go",enterprise:false,
   modules:[make("item"),make("item/line"),make("desk"),make("payment","billing"),make("payment/receipt","billing")]};
 const {page,button,errors,capture}=await open(t,d);
 const tree=page.locator("#editor .wb-tree");
 const branch=name=>button(name,tree);
 const modules=branch("Modules in inventory"), children=branch("Submodules of inventory / item");
 const visible=async name=>branch("View module "+name).count();
 await branch("View service inventory").waitFor();
 await capture("owners-open");
 assert.equal(await modules.count(),1,"service needs a separate disclosure");
 const offset=async n=>(await branch("View module "+n).locator("strong").boundingBox()).x;
 assert.ok(await offset("item/line")>await offset("item"),"submodules are indented relative to their parent");
 assert.match(await branch("View service inventory").innerText(),/3 modules/);
 assert.equal(await modules.getAttribute("aria-expanded"),"true");
 assert.equal(await children.getAttribute("aria-expanded"),"true");
 const initial=await page.evaluate(()=>localStorage.getItem("kimepop.design.1"));
 await children.press("ArrowLeft");
 assert.equal(await visible("item/line"),0);
 assert.equal(await visible("payment/receipt"),1);
 await children.and(page.locator(":focus")).waitFor();
 await modules.click();
 assert.equal(await modules.getAttribute("aria-expanded"),"false");
 assert.equal(await visible("item"),0);
 assert.equal(await visible("desk"),0);
 await capture("owners-folded");
 await branch("View module payment/receipt").press("Enter");
 await page.waitForURL(url=>url.searchParams.get("view")==="module"&&url.searchParams.get("module")==="payment/receipt");
 await page.goBack();
 await branch("View module payment/receipt").and(page.locator(":focus")).waitFor();
 assert.equal(await modules.getAttribute("aria-expanded"),"false");
 await modules.press("Enter");
 assert.equal(await visible("item"),1);
 assert.equal(await visible("item/line"),0);
 await children.press("ArrowRight");
 assert.equal(await visible("item/line"),1);
 await children.press("Space");
 assert.equal(await visible("item/line"),0);
 await page.reload();
 await children.waitFor();
 assert.equal(await children.getAttribute("aria-expanded"),"false");
 await page.setViewportSize({width:768,height:880});
 await page.emulateMedia({colorScheme:"dark"});
 await button("Collapse all",page.locator("#editor")).click();
 assert.equal(await visible("payment"),0);
 assert.equal(await visible("item"),0);
 await capture("owners-tablet");
 await button("Expand all",page.locator("#editor")).press("Enter");
 assert.equal(await visible("item/line"),1);
 assert.equal(await visible("payment/receipt"),1);
 await page.setViewportSize({width:320,height:680});
 await page.evaluate(()=>document.documentElement.style.fontSize="200%");
 await page.emulateMedia({forcedColors:"active"});
 await modules.click();
 await modules.and(page.locator(":focus")).waitFor();
 const boxes=await modules.evaluate(toggle=>{
   const owner=toggle.previousElementSibling, a=owner.getBoundingClientRect(),b=toggle.getBoundingClientRect();
   const editor=toggle.closest("#editor");
   return {width:b.width,height:b.height,gap:b.left-a.right,delta:Math.abs(a.height-b.height),
     over:Math.max(0,editor.scrollWidth-editor.clientWidth,document.documentElement.scrollWidth-innerWidth),
     chevrons:toggle.parentElement.querySelectorAll("button > svg").length,
     open:b.top>=editor.getBoundingClientRect().top-1&&b.bottom<=innerHeight+1};
 });
 t.diagnostic("Hierarchy controls "+JSON.stringify(boxes));
 assert.ok(boxes.width>=36&&boxes.height>=44&&boxes.gap>=-1&&boxes.delta<1);
 assert.equal(boxes.chevrons,1);
 assert.equal(boxes.over,0);
 assert.ok(boxes.open);
 await capture("owners-narrow");
 assert.equal(await page.evaluate(()=>localStorage.getItem("kimepop.design.1")),initial);
 assert.deepEqual(errors,[]);
});

test("folding a service near the end of a large project holds focus, position and ownership",async t=>{
 const modules=Array.from({length:1000},(_,i)=>({name:"entry"+i,domain:"",statuses:[],fields:[
   {name:"label",type:"string",required:true,array:false,arg:""}],
   ...(i<10?{}:{service:"domain-"+Math.floor(i/10)})}));
 const d={version:1,name:"catalog",database:"sqlite",nodeDatabase:"sqlite",runtime:"go",enterprise:false,modules};
 const {page,button,errors,capture}=await open(t,d);
 const editor=page.locator("#editor"), tree=editor.locator(".wb-tree");
 const owner=button("Modules in domain-80",tree);
 await button("View service catalog",tree).waitFor();
 await button("Collapse all",editor).click();
 await editor.evaluate(n=>n.scrollTop=n.scrollHeight*.8);
 await owner.waitFor();
 await owner.press("Enter");
 await owner.and(page.locator(":focus")).waitFor();
 await button("View module entry809",tree).waitFor();
 assert.equal(await button("View module entry790",tree).count(),0);
 const pos=()=>owner.evaluate(b=>b.getBoundingClientRect().y);
 const before=await pos();
 await owner.press("ArrowLeft");
 await owner.and(page.locator(":focus")).waitFor();
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.ok(Math.abs(before-await pos())<3,"fold keeps the same owner anchored");
 await owner.click();
 await button("View module entry809",tree).click();
 await page.waitForURL(/view=module&module=entry809/);
 await page.goBack();
 await button("View module entry809",tree).and(page.locator(":focus")).waitFor();
 assert.equal(await owner.getAttribute("aria-expanded"),"true");
 assert.equal(await button("View module entry790",tree).count(),0);
 assert.ok(await tree.locator("button").count()<125);
 await capture("owners-deep");
 assert.deepEqual(errors,[]);
});

test("duplicate parent and child names expand and reopen only in the intended service",async t=>{
 const {architectureFor}=await import("../../gui/web/project-model.mjs");
 const make=(name,service)=>({name,...(service?{service}:{}),domain:"",statuses:[],fields:[
   {name:service?"otherLabel":"ownLabel",type:"string",required:true,array:false,arg:""}]});
 const d={version:1,name:"catalog",database:"sqlite",nodeDatabase:"sqlite",runtime:"go",enterprise:false,
   modules:[make("entry"),make("entry/line"),make("entry","billing"),make("entry/line","billing")]};
 d.architecture=architectureFor(d);
 const owner=d.architecture.services.find(s=>s.name==="billing");
 const {page,button,capture,errors}=await open(t,d);
 const tree=page.locator("#editor .wb-tree");
 const first=button("Submodules of catalog / entry",tree);
 const other=button("Submodules of billing / entry",tree);
 const children=tree.getByRole("button",{name:"View module entry/line",exact:true});
 await first.waitFor();
 assert.equal(await children.count(),2);
 await first.click();
 assert.equal(await children.count(),1);
 assert.equal(await other.getAttribute("aria-expanded"),"true");
 await children.click();
 await page.waitForURL(url=>url.searchParams.get("view")==="module");
 assert.equal(new URL(page.url()).searchParams.get("memberId"),owner.id);
 await page.getByText("otherLabel",{exact:true}).first().waitFor();
 await page.goBack();
 await children.and(page.locator(":focus")).waitFor();
 assert.equal(await first.getAttribute("aria-expanded"),"false");
 await capture("owners-duplicate");
 await other.click();
 assert.equal(await children.count(),0);
 await first.press("Enter");
 assert.equal(await children.count(),1);
 await children.press("Enter");
 await page.waitForURL(url=>url.searchParams.get("view")==="module");
 assert.equal(new URL(page.url()).searchParams.get("memberId"),d.architecture.services.find(s=>s.name==="catalog").id);
 await page.getByText("ownLabel",{exact:true}).first().waitFor();
 assert.deepEqual(errors,[]);
});
