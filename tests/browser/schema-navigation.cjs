// Regression for the 18-card navigation review. Synthetic names and structure,
// including an isolated long name and a reference to a distant card.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const isolated = "archivedApplicationCorrespondence";
async function sample() {
  const { starter } = await import("../../gui/web/design.mjs");
  const d = starter();
  const model = d.modules[0];
  d.modules = Array.from({length:18},(_,i)=>{
    const name = i===0?"crmRecord":i===16?"crmSurvey":i===17?isolated:"section"+i;
    const fields = structuredClone(model.fields);
    if(i>=2) fields.push({...fields[0], name:'shortCode'});
    if(i>=5&&i<=16) fields[0]={name:"recordId",type:"ref",arg:i===16?"crmRecord":"section"+(i-4),required:true,array:false};
    return {...structuredClone(model), name, fields};
  });
  assert.equal(d.modules.flatMap(m=>m.fields).length,106);
  return d;
}
async function setup(t,{width=1807,height=1315,scale=1,touch=false,theme="dark",single=false,design,params=""}={}) {
  const d=design || await sample();
  if(single)d.modules.splice(1);
  const server=await host({port:0,chooseFolder:null});
  t.after(()=>server.close());
  const browser=await browserType.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce",colorScheme:theme,hasTouch:touch});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  page.setDefaultTimeout(5000);
  await page.addInitScript(({d,scale})=>{
    if(!localStorage.getItem("kimepop.design.1"))localStorage.setItem("kimepop.design.1",JSON.stringify(d));
    if(scale!==1)document.addEventListener("DOMContentLoaded",()=>document.documentElement.style.fontSize=16*scale+"px");
  },{d,scale});
  await page.goto("http://127.0.0.1:"+server.address().port+"/?view=schema"+params);
  const b=name=>page.getByRole("button",{name,exact:true});
  const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))));
  const search=async term=>{
    const q=page.getByLabel("Search schema",{exact:true});
    await q.fill(term);
    await q.press("Enter");
    await settle();
  };
  const capture=async name=>{
    await settle();
    if(process.env.KP_EVIDENCE)await page.screenshot({path:path.join(process.env.KP_EVIDENCE,"nav-"+name+".png")});
    return page.evaluate(()=>{
      const scroll=document.querySelector(".map-viewport");
      const main=document.querySelector("#editor");
      const visible=(node,clip=false)=>{
        const r=node.getBoundingClientRect();
        const c=(clip?scroll:main).getBoundingClientRect();
        return r.height>0&&r.width>0&&r.top>=Math.max(0,c.top,main.getBoundingClientRect().top)-1 &&
          r.bottom<=Math.min(innerHeight,c.bottom)+1 &&r.left>=c.left-1 &&r.right<=Math.min(c.right,innerWidth)+1;
      };
      return {shown:[...document.querySelectorAll(".diagram article .entity-head")].filter(n=>visible(n,true)).length,
        focus:document.activeElement.getAttribute("aria-label"),scroll:Math.round(scroll.scrollTop),
        zoom:document.querySelector(".map-scale").textContent,root:parseFloat(getComputedStyle(document.documentElement).fontSize),
        overflow:Math.max(document.documentElement.scrollWidth-innerWidth,main.scrollWidth-main.clientWidth),
        source:[...document.querySelectorAll(".trace-source")].some(n=>visible(n,true)),
        target:[...document.querySelectorAll(".trace-target")].some(n=>visible(n,true)),
        actions:[...document.querySelectorAll(".schema-trace button")].filter(n=>visible(n)).map(n=>n.getAttribute("aria-label")),
        first:[...document.querySelectorAll(".schema-edit-trigger")].filter(n=>visible(n,true)).map(n=>n.innerText).slice(0,1)};
    });
  };
  await page.locator(".map-viewport").waitFor();
  await settle();
  return {page,b,capture,search,settle,d};
}
test("Fit all includes 18 cards and search restores a readable isolated selection with compact mode",async t=>{
  const {page,b,capture,search}=await setup(t);
  t.diagnostic(JSON.stringify(await capture("initial")));
  await b("Fit all").click();
  const fit=await capture("fit");
  t.diagnostic(JSON.stringify(fit));
  assert.equal(fit.shown,18);
  assert.equal(await page.locator(".map-caption:visible").count(),18);
  for(const label of await page.locator(".map-caption span").evaluateAll(nodes=>nodes.map(node=>{
    const r=node.getBoundingClientRect();
    return {text:node.textContent, height:r.height, fits:node.scrollWidth<=node.clientWidth+1};
  }))) assert.ok(label.fits && label.height>=13, JSON.stringify(label));
  await search(isolated);
  const found=await capture("find");
  t.diagnostic(JSON.stringify(found));
  assert.equal(found.focus,"Open "+isolated+" fields");
  assert.ok(parseInt(found.zoom)>=85);
  await b("Layout tools").click();
  await b("Compact cards").click();
  await b("Fit selection").click();
  const before=await capture("compact");
  await page.reload();
  await page.locator(".map-viewport").waitFor();
  const after=await capture("restored");
  assert.equal(after.zoom,before.zoom);
  assert.ok(Math.abs(after.scroll-before.scroll)<4);
  assert.equal(await page.locator(".map-selected").getAttribute("aria-label"),isolated);
  assert.equal(await page.locator(".map-compact").count(),1);
});
test("a module title opens Fields separately and Back restores the search, camera and keyboard focus",async t=>{
  const {page,b,search,capture}=await setup(t,{width:768,height:900,theme:"light"});
  await search("crmSurvey");
  const original=await capture("return-from");
  assert.equal(original.focus,"Open crmSurvey fields");
  await page.keyboard.press("Enter");
  await b("Fields").waitFor();
  assert.equal(await page.locator("h1").innerText(), "crmSurvey");
  await page.goBack();
  await page.locator(".map-viewport").waitFor();
  const result=await capture("return-to");
  assert.equal(result.focus,original.focus);
  assert.equal(result.zoom,original.zoom);
  assert.ok(Math.abs(result.scroll-original.scroll)<4);
  assert.equal(await page.getByLabel("Search schema",{exact:true}).inputValue(),"crmSurvey");
});
test("a scoped search resolves repeated names to the right service, even through a different sidebar owner",async t=>{
  const {scenario}=await import("../../examples/designer/scenario.mjs");
  const design=scenario();
  const id=service=>design.architecture.services.find(s=>s.name===service).id;
  const {page,b,search,capture}=await setup(t,{design,params:"&memberId="+id("alpha")});
  const q=page.getByLabel("Find module",{exact:true});
  await q.fill("entry · beta");
  await q.press("Enter");
  await b("Open entry fields").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("memberId"),id("beta"));
  await search("entry.rating");
  await capture("repeated");
  assert.equal(await page.locator(".map-selected .owner-name").innerText(),"beta");
  await b("Open entry fields").click();
  assert.equal(new URL(page.url()).searchParams.get("memberId"),id("beta"));
});
test("sidebar and command search keep the developer on the schema and select the right module",async t=>{
  const {page,capture}=await setup(t);
  const q=page.getByLabel("Find module",{exact:true});
  await q.fill("crmSurvey");
  await q.press("Enter");
  assert.equal(new URL(page.url()).searchParams.get("view"),"schema");
  const shown=await capture("sidebar");
  assert.equal(shown.focus,"Open crmSurvey fields");
  assert.equal(await page.locator(".map-selected").getAttribute("aria-label"),"crmSurvey");
  await page.keyboard.press("Control+k");
  const command=page.getByLabel("Search tools",{exact:true});
  await command.fill(isolated);
  await command.press("Enter");
  const found=await capture("palette");
  assert.equal(found.focus,"Open "+isolated+" fields");
  assert.equal(await page.locator(".map-selected").getAttribute("aria-label"),isolated);
});
test("trace navigation keeps its controls available and returns to the selected field",async t=>{
  const {b,capture,search,page}=await setup(t,{width:1120,height:780,theme:"light"});
  await search("crmSurvey.recordId");
  const selected=await capture("selected");
  t.diagnostic(JSON.stringify(selected));
  await b("Source field").click();
  const source=await capture("source");
  await b("Fit both").click();
  const both=await capture("both");
  await b("Back to selection").click();
  const back=await capture("back");
  for(const state of [source,both,back])t.diagnostic(JSON.stringify(state));
  assert.ok(source.source&&source.actions.includes("Fit both")&&source.actions.includes("Target module"));
  assert.ok(both.source&&both.target&&both.actions.includes("Back to selection"));
  assert.ok(back.source&&back.actions.includes("Target module"));
  assert.equal(back.zoom,selected.zoom);
  await b("Target module").click();
  const to=await capture("target");
  assert.ok(to.target&&to.actions.includes("Source field"));
  assert.equal(to.focus,"Open crmRecord fields");
  await b("Back to selection").click();
  const previous = await capture("previous");
  assert.ok(previous.source && previous.actions.includes("Target module"));
  assert.equal(previous.scroll,back.scroll);
  await b("One hop").click();
  await search(isolated);
  assert.equal(await page.locator(".map-selected").getAttribute("aria-label"),isolated);
  assert.ok(await page.locator(".map-selected").isVisible());
  assert.equal(await page.locator(".diagram article:visible").count(),18);
});
test("direct trace choices release the previous subgraph and restore reachable endpoints",async t=>{
  const {page,b,capture,search,settle}=await setup(t,{width:1120,height:780,theme:"light"});
  const picker=page.getByRole("button",{name:/^Trace relationship ·/});
  const visible=()=>page.locator(".diagram article:visible").evaluateAll(
    nodes=>nodes.map(n=>n.getAttribute("aria-label")).sort(),
  );
  async function choose(name,keyboard){
    const option=page.getByRole("option",{name,exact:true});
    if(keyboard){
      await picker.press("Enter");
      await page.getByLabel("Search Trace relationship").fill(name);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
    }else{
      await picker.click();
      await option.click();
    }
    await settle();
    assert.equal(await picker.getAttribute("aria-label"),"Trace relationship · "+name);
    assert.ok(await picker.evaluate(n=>document.activeElement===n));
  }
  await search("crmSurvey.recordId");
  await b("One hop").press("Enter");
  assert.deepEqual(await visible(),["crmRecord","crmSurvey"]);
  await choose("All relationships",true);
  const restored=(await visible()).length;
  await capture("picker-all");
  await choose("section9.recordId → section5",false);
  await b("Downstream").click();
  await choose("section9.recordId → section5",true);
  assert.deepEqual(await visible(),["section1","section5","section9"]);
  await b("Fit both").press("Enter");
  await choose("section6.recordId → section2",true);
  assert.equal((await visible()).length,18);
  await b("Back to selection").press("Enter");
  assert.equal((await visible()).length,18,"an old camera checkpoint must not hide the new pair");
  await b("Fit both").press("Enter");
  const pair=await capture("picker-both");
  await b("Target module").press("Enter");
  const target=await capture("picker-target");
  await b("Upstream").press("Enter");
  assert.deepEqual(await visible(),["section10","section14","section2","section6"]);
  await b("Clear trace").press("Enter");
  const clear=await capture("picker-clear");
  const result={restored,source:pair.source,target:pair.target,jump:target.focus,
    all:(await visible()).length,focus:clear.focus};
  t.diagnostic(JSON.stringify(result));
  assert.deepEqual(result,{restored:18,source:true,target:true,jump:"Open section2 fields",
    all:18,focus:"Trace relationship · All relationships"});
});
for(const scale of [1,2])test("320px at "+scale*100+"% shows a field before secondary tools and keeps touch navigation reachable",async t=>{
  const {capture,b,search,page}=await setup(t,{width:320,height:scale===2?640:740,scale,touch:true});
  const start=await capture("mobile-"+scale);
  t.diagnostic(JSON.stringify(start));
  assert.equal(start.root,16*scale);
  assert.equal(start.overflow,0);
  assert.ok(start.first.length,"a field is visible on arrival");
  await search("crmSurvey.recordId");
  const selected=await capture("mobile-search-"+scale);
  assert.equal(selected.overflow,0);
  assert.equal(selected.source,true);
  await b("Configure crmSurvey.recordId").tap();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  assert.ok((await capture("mobile-close-"+scale)).source);
  await b("Fit both").tap();
  const both=await capture("mobile-fit-"+scale);
  assert.ok(both.actions.includes("Back to selection"));
  const summary=await page.locator(".trace-jumps").innerText();
  assert.match(summary,/crmSurvey\.recordId/);
  assert.match(summary,/crmRecord/);
  await b("Back to selection").tap();
  assert.ok((await capture("mobile-return-"+scale)).source);
});
test("an enlarged short viewport keeps draft cancellation and committing a change in reach",async t=>{
  const {page,b,search,capture}=await setup(t,{width:320,height:520,scale:2,touch:true});
  await search("crmSurvey.sku");
  await b("Edit crmSurvey.sku").tap();
  const name=page.locator(".schema-inline").getByLabel("Field name",{exact:true});
  await name.fill("changed");
  await b("Cancel").tap();
  await b("Edit crmSurvey.sku").tap();
  assert.equal(await name.inputValue(),"sku");
  await name.fill("newSKU");
  await b("Done").tap();
  await b("Edit crmSurvey.newSKU").waitFor();
  assert.equal((await capture("short-applied")).overflow,0);
  await page.reload();
  await b("Edit crmSurvey.newSKU").waitFor();
});
test("a single module points to the supported self-reference action",async t=>{
  const {page,b}=await setup(t,{single:true,width:768,height:850});
  assert.ok(await b("Add relationship").isEnabled());
  assert.match(await page.locator(".schema-hint").innerText(),/Add relationship/);
});
