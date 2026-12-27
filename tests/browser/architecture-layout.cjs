const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");

async function open(t, data, width=1440, observe) {
 const server=await host({port:0,chooseFolder:null});
 t.after(()=>server.close());
 const browser=await browserType.launch();
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width,height:875},reducedMotion:"reduce",colorScheme:width>1000?"dark":"light"});
 const errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 t.after(()=>assert.deepEqual(errors,[]));
 page.setDefaultTimeout(12000);
 if(observe)await page.addInitScript(observe);
 await page.addInitScript(d=>{
   if(!localStorage.getItem("kimepop.design.1"))localStorage.setItem("kimepop.design.1",JSON.stringify(d));
 },data);
 await page.goto("http://127.0.0.1:"+server.address().port+"/?view=architecture");
 const b=(name,root=page)=>root.getByRole("button",{name,exact:true}).first();
 const read=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("kimepop.design.1")));
 const cap=async label=>{if(process.env.KP_EVIDENCE)await page.screenshot({path:path.join(process.env.KP_EVIDENCE,"architecture-"+label+".png")})};
 const units=page.locator(".arch-node");
 const dialog=page.locator("dialog[open]").last();
 const download=async name=>{
   const done=page.waitForEvent("download");
   await b(name,dialog).click();
   const file=await done;
   return {name:file.suggestedFilename(),body:fs.readFileSync(await file.path())};
 };
 await b("Select alpha").waitFor({timeout:30000}).catch(async e=>{await cap("initial-error");throw e;});
 return {page,b,read,cap,units,dialog,download};
}
test("saved service positions travel with the design while camera state and hidden cards stay personal",async t=>{
 const {scenario}=await import("../../examples/designer/scenario.mjs");
 const d=scenario();
 d.architecture.services[0].x=420;
 d.architecture.services[0].y=832;
 const {page,b,read,cap,units,dialog}=await open(t,d);
 const alpha=units.first();
 const position=()=>alpha.evaluate(n=>[n.offsetLeft,n.offsetTop]);
 await page.waitForFunction(()=>document.querySelector(".arch-node").offsetLeft===420,{},{timeout:3500});
 assert.deepEqual(await position(),[420,832]);
 await b("Move alpha").press("Shift+ArrowRight");
 assert.deepEqual(await position(),[436,832]);
 assert.deepEqual((await read()).architecture,d.architecture);
 await b("Layout tools").click();
 await b("Undo layout").click();
 assert.deepEqual(await position(),[420,832]);
 await b("Redo layout").click();
 assert.deepEqual(await position(),[436,832]);
 await b("Save project layout").click();
 await dialog.getByText(/1 service position/).first().waitFor();
 await cap("layout");
 await page.keyboard.press("Escape");
 assert.deepEqual((await read()).architecture,d.architecture);
 await b("Save project layout").click();
 await b("Cancel",dialog).click();
 await dialog.waitFor({state:"detached"});
 assert.ok(await b("Save project layout").evaluate(n=>n===document.activeElement));
 assert.deepEqual(await position(),[436,832],"Cancel keeps the personal layout");
 assert.deepEqual((await read()).architecture,d.architecture,"Cancel leaves the project layout unchanged");
 await b("Save project layout").press("Enter");
 await b("Save 1 position",dialog).click();
 await page.waitForFunction(()=>JSON.parse(localStorage.getItem("kimepop.design.1")).architecture.services[0].x===436);
 const stored=await read();
 const expected=structuredClone(d.architecture);
 expected.services[0].x=436;
 assert.deepEqual(stored.architecture,expected);
 await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("kimepop.camera.")).forEach(k=>localStorage.removeItem(k)));
 await page.reload();
 await b("Select alpha").waitFor();
 await page.waitForFunction(()=>document.querySelector(".arch-node").offsetLeft===436);
 assert.deepEqual(await position(),[436,832]);
 await b("Move alpha").press("Shift+ArrowLeft");
 await b("Layout tools").click();
 await b("Use project layout").click();
 assert.deepEqual(await position(),[436,832]);
 await cap("restored");
});
test("diagram export captures the filtered services and contracts without executable markup or private fields",async t=>{
 const {scenario}=await import("../../examples/designer/scenario.mjs");
 const d=scenario();
 d.architecture.services[1].label='Stock <svg onload="alert(2)"> & Co';
 d.architecture.services[1].owner="DO_NOT_INCLUDE";
 const {page,b,cap,dialog,download}=await open(t,d);
 await page.getByLabel("Filter relationships",{exact:true}).fill("reserve");
 await b("Layout tools").click();
 await b("Export diagram").click();
 await dialog.getByText(/2 services.*1 relationship/).waitFor();
 await cap("export");
 const svg=await download("Download SVG"),code=svg.body.toString();
 assert.equal(svg.name,"kimepop-architecture.svg");
 assert.doesNotMatch(code,/<svg onload|DO_NOT_INCLUDE|delivery|order\.sent|<script|<foreignObject/);
 assert.match(code,/&lt;svg/);
 assert.match(code,/reserve/);
 const png=await download("Download PNG");
 assert.equal(png.name,"kimepop-architecture.png");
 assert.equal(png.body.subarray(0,8).toString("hex"),"89504e470d0a1a0a");
 assert.ok(png.body.readUInt32BE(16)>200&&png.body.readUInt32BE(20)>100);
 const graph=await download("Download Mermaid");
 assert.equal(graph.name,"kimepop-architecture.mmd");
 assert.match(graph.body.toString(),/^flowchart LR/);
 assert.doesNotMatch(graph.body.toString(),/<svg|DO_NOT_INCLUDE|order.sent/);
 assert.match(graph.body.toString(),/reserve/);
 require("../../scripts/acceptance/control-receipt.cjs").confirm("architecture-svg");
 await page.keyboard.press("Escape");
 await page.waitForFunction(()=>document.activeElement?.getAttribute("aria-label")==="Export diagram");
 await b("Export diagram").press("Enter");
 await b("Done",dialog).press("Enter");
 await page.waitForFunction(()=>document.activeElement?.getAttribute("aria-label")==="Export diagram");
 assert.equal(await page.getByLabel("Filter relationships",{exact:true}).inputValue(),"reserve");
});

test("a draft pages unlinked requirements without an open source folder or an edit button",async t=>{
 const {scenario}=await import("../../examples/designer/scenario.mjs");
 const d=scenario();
 d.architecture.requirements=Array.from({length:52},(_,i)=>({
   id:"Acceptance."+String(i+1).padStart(2,"0"),service:"alpha",module:"entry",
   owner:"Inventory",criteria:"Check the selected owner.",rule:"",test:"",workflow:"",operation:""
 }));
 const {page,b,read,cap}=await open(t,d);
 const before=await read();
 await b("Project catalogue").press("Enter");
 await b("Source links").press("Enter");
 await page.getByText(/Open the generated workspace folder/).waitFor();
 const rows=page.locator(".project-catalogue .source-line");
 assert.equal(await rows.count(),50);
 await page.setViewportSize({width:768,height:720});
 await page.emulateMedia({forcedColors:"active"});
 await b("Show more").press("Enter");
 const entry=page.getByRole("article",{name:"Acceptance.51",exact:true});
 assert.equal(await rows.count(),52);
 assert.equal(await entry.getByRole("button").count(),0);
 assert.ok(await entry.evaluate(el=>{
   const box=el.getBoundingClientRect(),style=getComputedStyle(el);
   return document.activeElement===el && style.outlineStyle!=="none" &&
     box.top>=document.querySelector("#top").getBoundingClientRect().bottom-1 && box.bottom<=innerHeight+1;
 }));
 assert.deepEqual(await read(),before);
 await cap("requirements-more");
});

function countLinkPaints(){
  window.linkPaints = 0;
  new MutationObserver(changes=>{
    for(const change of changes) if(change.target.matches?.(".arch-links")) window.linkPaints++;
  }).observe(document,{childList:true,subtree:true});
}

async function settle(page){
  return page.evaluate(async ()=>{
    for(let i=0;i<4;i++)await new Promise(requestAnimationFrame);
    return window.linkPaints;
  });
}

test("resizing the map retains keyboard focus on the same contract and an opened minimap shows the current viewport",async t=>{
 const {scenario}=await import("../../examples/designer/scenario.mjs");
 const {page,b}=await open(t,scenario(),1440,countLinkPaints);
 const chip=page.locator(".arch-chip").first();
 await chip.waitFor();
 await settle(page);
 const name=await chip.getAttribute("aria-label");
 await chip.focus();
 await page.setViewportSize({width:1360,height:838});
 await settle(page);
 assert.equal(await page.evaluate(()=>document.activeElement.getAttribute("aria-label")),name);
 await b("Layout tools").click();
 const toggle=b("Minimap");
 await toggle.press("Enter");
 const mini=page.locator(".map-mini");
 await mini.waitFor();
 assert.equal(await toggle.getAttribute("aria-pressed"),"true");
 assert.ok(await mini.evaluate(c=>c.getContext("2d").getImageData(0,0,c.width,c.height).data.some(v=>v)));
 await toggle.press("Space");
 assert.equal(await toggle.getAttribute("aria-pressed"),"false");
 assert.ok(await mini.isHidden());
});

test("switching contracts between the same two services redraws the correct arrow and keyboard action",async t=>{
 const {scenario}=await import("../../examples/designer/scenario.mjs");
 const design=scenario();
 const {page,b}=await open(t,design,1440,countLinkPaints);
 for(const contract of ["place","reserve"]){
   await page.getByLabel("Filter relationships",{exact:true}).fill(contract);
   const edge=design.architecture.relations.find(item=>item.contract===contract);
   const chip=page.locator(".arch-chip").filter({hasText:"HTTP"});
   await settle(page);
   assert.equal(await chip.count(),1);
   assert.match(await chip.getAttribute("aria-label"),new RegExp(contract));
   const from=await b("Select alpha").evaluate(button=>button.closest("article").getBoundingClientRect().toJSON());
   const to=await b("Select beta").evaluate(button=>button.closest("article").getBoundingClientRect().toJSON());
   const points=await page.locator(".arch-links .kind-http").evaluate(line=>
     [0,line.getTotalLength()].map(len=>{
       const point=line.getPointAtLength(len).matrixTransform(line.getScreenCTM());
       return [point.x,point.y];
     }));
   for(const [i,card] of [from,to].entries()){
     const [x,y]=points[i];
     assert.ok(Math.min(Math.abs(x-card.left),Math.abs(x-card.right))<2,"line meets the correct card");
     assert.ok(y>card.top&&y<card.bottom,"line stays inside the card height");
   }
   if(contract==="reserve"){
     await chip.press("Enter");
     await page.waitForURL(url=>url.searchParams.get("edge")===edge.id);
   }
 }
});

async function largeServiceDesign(runtime="go") {
 const {scenario}=await import("../../examples/designer/scenario.mjs");
 const {architectureFor}=await import("../../gui/web/project-model.mjs");
 const d=scenario(100);
 d.modules=d.architecture.services.flatMap(({name:service},i)=>Array.from({length:10},(_,j)=>({
   name:"part"+j,domain:"",...(i?{service}:{}),statuses:[],
   fields:Array.from({length:100},(_,k)=>({name:"key"+i+"_"+j+"_"+k,type:"string",array:false,required:false,arg:""}))
 })));
 const basis=d.architecture.relations[0],a=d.architecture=architectureFor(d);
 a.relations=a.services.flatMap(({id:from},i)=>Array.from({length:50},(_,j)=>({
   ...basis,id:"00000000-0000-4000-8000-"+String(50000+i*50+j).padStart(12,"0"),
   from,to:a.services[(i+j+1)%100].id,contract:"policy-"+i+"-"+j,resource:"",field:"",
 })));
 d.runtime=runtime;
 return d;
}

for (const runtime of ["go","node"]) test(runtime+" finds a module across 100 services without rebuilding unrelated cards",async t=>{
 const d=await largeServiceDesign(runtime);
 const raw=JSON.stringify(d);
 const packed={packed:2,index:{name:d.architecture.project.name,runtime,count:1000},size:Buffer.byteLength(raw),data:require("node:zlib").gzipSync(raw).toString("base64")};
 const {page,units}=await open(t,packed,1440);
 const search=page.getByLabel("Search services and modules",{exact:true});
 const card=page.locator(".arch-node.current");
 await page.getByText("5000 of 5000 relationships",{exact:true}).waitFor();
 const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 await frame();
 const stable=await units.first().elementHandle();
 const samples=[];
 for(const owner of ["member-100","member-98","member-99","member-100"]){
   await search.fill(owner+" / part9");
   const start=performance.now();
   await search.press("Enter");
   await card.getByRole("button",{name:"Select "+owner,exact:true}).waitFor();
   await frame();
   samples.push(Math.round(performance.now()-start));
   const resource=d.architecture.resources.find(m=>m.service===owner && m.name==="part9");
   const query=new URL(page.url()).searchParams;
   assert.equal(query.get("resource"),resource.id);
   assert.equal(query.get("node"),d.architecture.services.find(s=>s.name===owner).id);
   await page.locator(".arch-side").getByRole("heading",{name:owner+" / part9",exact:true}).waitFor();
 }
 t.diagnostic(JSON.stringify({runtime,warmup:samples[0],selectionMs:samples.slice(1)}));
 assert.ok(await stable.evaluate(el=>el.isConnected),"Selection replaced an unrelated service card");
 await page.goBack();
 await card.getByRole("button",{name:"Select member-99",exact:true}).waitFor();
 assert.equal(await search.inputValue(),"member-100 / part9");
});

test("100 services, 1,000 modules, 100,000 fields and 5,000 directed relationships stay searchable without rendering the whole list",async t=>{
 const {readDesign}=await import("../../gui/web/design.mjs");
 const d=await largeServiceDesign(),a=d.architecture;
 const raw=JSON.stringify(d);
 const start=performance.now();
 readDesign(raw);
 const parse=Math.round(performance.now()-start);
 const packed={packed:2,index:{name:a.project.name,runtime:d.runtime,count:1000},size:Buffer.byteLength(raw),data:require("node:zlib").gzipSync(raw).toString("base64")};
 const {page,b,cap,units}=await open(t,packed,1440,countLinkPaints);
 const bar=page.getByLabel("Filter relationships",{exact:true});
 await page.getByText("5000 of 5000 relationships",{exact:true}).waitFor();
 const ready=await page.evaluate(()=>performance.now());
 const paints=await settle(page);
 t.diagnostic("Initial relationship draws: "+paints);
 assert.ok(paints>=1&&paints<=2,"Render the fitted map once, allowing one responsive correction");
 const results=page.locator(".arch-list");
 const state=await page.evaluate(()=>({buttons:document.querySelectorAll(".arch-list button").length,paths:document.querySelectorAll(".arch-links path").length,nodes:document.querySelectorAll("*").length}));
 assert.equal(await units.count(),100);
 const filter=performance.now();
 await bar.fill("policy-99-49");
 await page.getByText("1 of 5000 relationships",{exact:true}).waitFor();
 const matched=results.getByRole("button",{name:/policy-99-49/});
 await matched.waitFor();
 const matchMs=Math.round(performance.now()-filter);
 // Measure full-project copies during inspection, never the initial import.
 await page.evaluate(()=>{
   const write=JSON.stringify;
   let count=0;
   JSON.stringify=function(value,...args){
     if(value?.modules?.length===1000&&value.architecture?.relations?.length===5000)count++;
     return write(value,...args);
   };
   window.finishCount=()=>{JSON.stringify=write;return count;};
 });
 await matched.click();
 await page.getByRole("heading",{name:"Relationships",exact:true}).waitFor();
 assert.match(page.url(),/edge=/);
 await settle(page);
 const copies=await page.evaluate(()=>window.finishCount());
 t.diagnostic("Whole draft serializations during contract inspection: "+copies);
 assert.equal(copies,0,"Selecting a saved contract must not serialize or rewrite the draft");
 await cap("large-filter");
 const info={rawBytes:packed.size,compressedBytes:packed.data.length,parseMs:parse,readyMs:Math.round(ready),queryMs:matchMs,paints,copies,...state};
 if(process.env.KP_EVIDENCE)fs.writeFileSync(path.join(process.env.KP_EVIDENCE,"large-graph.json"),JSON.stringify(info,null,2));
 t.diagnostic(JSON.stringify(info));
 assert.ok(state.buttons<150,"The browser should only mount the first page of relationships.");
 assert.ok(state.paths<1000,"Dense routes should share SVG path batches.");
 await bar.fill("");
 await results.getByRole("button",{name:"Show more relationships",exact:true}).click();
 assert.ok(await results.getByRole("button").count()>50);
 await page.reload();
 await b("Select alpha").waitFor({timeout:30000});
 assert.equal(await units.count(),100);
});

test("layout preview preserves pinned cards, applies the shown positions, and undo restores the map", async t => {
  const {scenario}=await import("../../examples/designer/scenario.mjs");
  const d=scenario();
  Object.assign(d.architecture.services[0],{x:36,y:36});
  const {page,b,read,cap,dialog,units}=await open(t,d);
  const actual=()=>units.evaluateAll(cards=>cards.map(n=>[n.offsetLeft,n.offsetTop,n.offsetWidth,n.offsetHeight]));
  const preview=()=>dialog.locator("svg.map-plan rect[data-card]").evaluateAll(rects=>rects.map(n=>
    ["x","y","width","height"].map(k=>Number(n.getAttribute(k)))));
  await b("Move alpha").click();
  await b("Layout tools").click();
  await b("Pin selection").click();
  const original=await actual();
  for(const mode of ["Horizontal layout","Vertical layout"]) {
    await b(mode).click();
    const plan=await preview();
    assert.equal(plan.length,original.length);
    assert.deepEqual(plan[0],original[0]);
    assert.notDeepEqual(plan,original);
    assert.deepEqual(await actual(),original);
    for(const [i,[x,y,w,h]] of plan.entries())for(const [a,v,c,e] of plan.slice(i+1))
      assert.ok(x+w<=a || a+c<=x || y+h<=v || v+e<=y,"planned cards must not overlap");
    await cap("plan-"+mode.split(" ")[0]);
    if(mode==="Horizontal layout"){
      const originalSize=page.viewportSize();
      await page.setViewportSize({width:481,height:750});
      await b("Proposed",dialog).waitFor();
      await page.setViewportSize({width:480,height:750});
      await b("Compare positions · Proposed",dialog).press("Enter");
      await page.getByRole("option",{name:"Current",exact:true}).press("Enter");
      assert.deepEqual(await preview(),original);
      await page.setViewportSize(originalSize);
      await b("Current",dialog).waitFor();
    }else await b("Current",dialog).click();
    assert.deepEqual(await preview(),original);
    await b("Proposed",dialog).click();
    assert.deepEqual(await preview(),plan);
    await page.keyboard.press("Escape");
    assert.deepEqual(await actual(),original);
    await page.waitForFunction(name=>document.activeElement?.getAttribute("aria-label")===name,mode);
    await b(mode).click();
    await b("Apply layout",dialog).click();
    assert.deepEqual(await actual(),plan);
    await b("Undo layout").click();
    assert.deepEqual(await actual(),original);
    assert.deepEqual((await read()).architecture,d.architecture);
  }
});
