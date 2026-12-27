const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType }=require("./fixture-engine.cjs");
const gui=require("../../gui/server");

async function fixture(t, lens="", {count,viewport={width:1440,height:970},configure}={}){
 const {scenario}=await import("../../examples/designer/scenario.mjs");
 const data=scenario(count);
 if(count) data.architecture.relations=[];
 for (const s of data.architecture.services.slice(0,3)) s.unit="Regional office";
 data.modules[0].statuses=["draft","active"];
 data.modules[0].behavior={permissions:{read:"entry:read"}};
 configure?.(data);
 const server=await gui({port:0,chooseFolder:null});
 t.after(()=>server.close());
 const browser=await browserType.launch();
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport,colorScheme:"dark",reducedMotion:"reduce"});
 page.setDefaultTimeout(7500);
 const errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 t.after(()=>assert.deepEqual(errors,[]));
 await page.addInitScript(d=>{
   if(!localStorage.getItem("kimepop.design.1"))localStorage.setItem("kimepop.design.1",JSON.stringify(d));
 },data);
 const url="http://127.0.0.1:"+server.address().port+"/?view=architecture";
 await page.goto(url+(lens?"&lens="+lens:""));
 const stage=page.locator(".architecture-stage");
 const b=name=>stage.getByRole("button",{name,exact:true}).first();
 const cap=async name=>{if(process.env.KP_EVIDENCE)await page.screenshot({path:path.join(process.env.KP_EVIDENCE,"map-"+name+".png")});};
 const choice=()=>stage.getByRole("button",{name:/^Map view ·/});
 async function choose(name){
   assert.equal(await choice().count(),1,"make the view picker available on the graph");
   await choice().press("Enter");
   await page.getByRole("option",{name,exact:true}).press("Enter");
   await b("Map view · "+name).waitFor();
 }
 return {page,data,b,url,cap,choice,choose,stage,side:page.locator(".arch-side")};
}
for(const [count,width,height] of [[11,1807,1315],[37,1440,970]]){
 test(`first desktop view fits all ${count} services and preserves a manual zoom on reload`,async t=>{
  const {page,stage,cap,b}=await fixture(t,"",{count,viewport:{width,height}});
  const last=b("Select member-"+count);
  await last.waitFor();
  const zoom=stage.locator(".map-scale");
  await page.waitForFunction(()=>document.querySelector(".map-scale")?.textContent.endsWith("%"));
  await cap("all-"+count);
  const view=await stage.evaluate(stage=>{
   const box=stage.querySelector(".map-viewport").getBoundingClientRect();
   const labels=[...stage.querySelectorAll(".arch-select span")];
   return {
    count:labels.length,
    clipped:labels.filter(label=>{
     const r=label.getBoundingClientRect();
     return r.x<box.x||r.right>box.right||r.top<box.y||r.bottom>Math.min(innerHeight,box.bottom);
    }).map(label=>label.textContent),
    shortest:Math.min(...labels.map(label=>label.getBoundingClientRect().height)),
   };
  });
  assert.equal(view.count,count);
  assert.deepEqual(view.clipped,[]);
  assert.ok(view.shortest>=14,"service labels remain readable at overview zoom");
  await last.press("Enter");
  await page.waitForFunction(()=>document.querySelector(".arch-node.current .arch-meta")?.getBoundingClientRect().height>0);
  const active=stage.locator(".arch-node.current");
  assert.match(await active.innerText(),new RegExp("member-"+count));
  const before=await zoom.textContent();
  await b("Zoom in").click();
  const manual=await zoom.textContent();
  assert.notEqual(manual,before);
  await page.reload();
  await last.waitFor();
  await page.waitForFunction(value=>document.querySelector(".map-scale")?.textContent===value,manual);
 });
}
test("Back restores the project overview after a service search and a deep link reveals the actual owner",async t=>{
 const {page,stage,b,data,url}=await fixture(t,"",{count:37});
 await b("Select alpha").waitFor();
 const search=stage.getByLabel("Search services and modules",{exact:true});
 const read=()=>stage.evaluate(s=>{
  const viewport=s.querySelector(".map-viewport");
  const v=viewport.getBoundingClientRect();
  const title=s.querySelector(".arch-node.current .arch-select")?.getBoundingClientRect();
  const anchor=s.querySelector(".arch-select").getBoundingClientRect();
  return {scale:s.querySelector(".map-scale").textContent,x:viewport.scrollLeft,y:viewport.scrollTop,
    left:Math.round(anchor.left-v.left),top:Math.round(anchor.top-v.top),
    visible:!!title&&title.left>=v.left&&title.right<=v.right&&title.top>=v.top&&title.bottom<=v.bottom};
 });
 const settled=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 await settled();
 const overview=await read();
 await search.fill("member-37");
 // Search should center the destination once. Drawing the old overview at
 // full zoom just before unmounting it makes a large graph stutter.
 await stage.evaluate(s=>{
   const board=s.querySelector(".arch-plane").firstElementChild;
   const original=board.style.transform;
   window.oldMapZoom=()=>board.style.transform!==original;
   const selection=[...board.querySelectorAll(".map-selected")];
   window.oldMapSelectionChanged=()=>{
     const after=board.querySelectorAll(".map-selected");
     return selection.length!==after.length||selection.some((card,i)=>card!==after[i]);
   };
   // Opening a result should mount it at the readable scale. Applying the
   // previous overview scale first forces a second layout of every card.
   window.mountedScales=[];
   window.scaleObserver=new MutationObserver(records=>{
     for(const row of records)if(row.target!==board&&row.target.parentElement?.classList.contains("arch-plane")){
       const old=row.oldValue?.match(/transform:\s*scale\(([^)]+)\)/);
       if(old)window.mountedScales.push(Number(old[1]));
     }
   });
   window.scaleObserver.observe(document.body,{subtree:true,attributes:true,attributeFilter:["style"],attributeOldValue:true});
 });
 await search.press("Enter");
 await stage.locator(".arch-node.current").waitFor();
 await settled();
 assert.equal((await read()).visible,true);
 assert.equal(await page.evaluate(()=>window.oldMapZoom()),false,"Keep the old camera until the selected view opens");
 assert.equal(await page.evaluate(()=>window.oldMapSelectionChanged()),false,"Select the search result only in the destination diagram");
 assert.equal(await stage.locator(".arch-node.current.map-selected").count(),1);
 const mounted=await page.evaluate(()=>{
   window.scaleObserver.disconnect();
   const board=document.querySelector(".arch-plane").firstElementChild;
   return [...new Set([...window.mountedScales,Number(board.style.transform.match(/scale\(([^)]+)\)/)[1])])];
 });
 assert.deepEqual(mounted,[1],"Opening a distant search result should apply its final scale once");
 await page.goBack();
 await stage.locator(".arch-node.current").waitFor({state:"detached"});
 await settled();
 assert.equal(await search.inputValue(),"member-37");
 assert.ok(await search.evaluate(n=>n===document.activeElement),"Back returns focus to the prior search");
 assert.deepEqual(await read(),overview);
 await page.goto(url+"&node="+data.architecture.services[30].id);
 await stage.locator(".arch-node.current").waitFor();
 await settled();
 assert.equal((await read()).visible,true);
 assert.match(await stage.locator(".arch-node.current .arch-meta").innerText(),/Go/);
});

test("module search preserves its exact owner, target, impact and return path", async t=>{
 const {page,stage,b,data,url,side,cap}=await fixture(t,"",{count:37});
 const owner=data.architecture.services.find(s=>s.name==="member-37");
 const resource=data.architecture.resources.find(m=>m.service===owner.name&&m.name==="entry");
 const search=stage.getByLabel("Search services and modules",{exact:true});
 const selected=side.getByRole("heading",{name:"member-37 / entry",exact:true});
 const inspect=side.getByRole("button",{name:"Open module entry",exact:true});
 const params=()=>new URL(page.url()).searchParams;
 await b("Select alpha").waitFor();
 await search.fill("member-37 / entry");
 await search.press("Enter");
 await stage.locator(".arch-node.current").getByRole("button",{name:"Select member-37"}).waitFor();
 await cap("module-search");
 assert.equal(params().get("node"),owner.id);
 assert.equal(params().get("resource"),resource.id,"a module hit must keep the resource, even when every service owns an entry");
 await selected.waitFor();
 await page.reload();
 await selected.waitFor();
 await side.getByRole("button",{name:"Impact",exact:true}).click();
 await page.waitForURL(/view=impact/);
 assert.equal(params().get("resource"),resource.id);
 await selected.first().waitFor();
 await page.goBack();
 await inspect.press("Enter");
 await page.waitForURL(/view=module/);
 assert.equal(params().get("memberId"),owner.id);
 assert.equal(params().get("module"),"entry");
 await page.goBack();
 await inspect.waitFor();
 await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==="Open module entry");
 assert.ok(await inspect.evaluate(n=>n===document.activeElement));
 await page.goBack();
 await b("Select alpha").waitFor();
 assert.equal(await search.inputValue(),"member-37 / entry");
 assert.ok(await search.evaluate(n=>document.activeElement===n));
 const wrong=new URL(url);
 wrong.searchParams.set("node",data.architecture.services[0].id);
 wrong.searchParams.set("resource",resource.id);
 await page.goto(wrong.href);
 await page.getByText("Selection unavailable",{exact:true}).waitFor();
 assert.equal(await inspect.count(),0);
});
test("a submodule search can open directly from its card on a compact map",async t=>{
 const {page,stage,b,cap,data}=await fixture(t,"",{viewport:{width:320,height:740}});
 const owner=data.architecture.services.find(s=>s.name==="alpha");
 const search=stage.getByLabel("Search services and modules",{exact:true});
 await b("Select alpha").waitFor();
 await page.emulateMedia({colorScheme:"light"});
 await page.evaluate(()=>document.documentElement.style.fontSize="200%");
 await search.fill("entry/detail");
 await search.press("ArrowDown");
 await page.keyboard.press("Enter");
 await page.waitForURL(/resource=/);
 const current=stage.locator(".arch-node.current");
 await current.waitFor();
 await cap("selected-submodule");
 const open=current.getByRole("button",{name:"Open module entry/detail",exact:true});
 assert.equal(await open.count(),1,"keep the selected module on the visible card when the inspector is below the canvas");
 for(const [width,height,scale] of [[320,740,2],[768,920,1],[1440,980,1]]){
   await page.setViewportSize({width,height});
   await page.evaluate(n=>document.documentElement.style.fontSize=n*100+"%",scale);
   await page.emulateMedia({forcedColors:width===768?"active":"none",colorScheme:width===1440?"dark":"light"});
   await open.scrollIntoViewIfNeeded();
   await cap("selected-submodule-"+width);
   assert.ok(await open.evaluate(n=>n.scrollWidth<=n.clientWidth+1&&n.scrollHeight<=n.clientHeight+1));
   assert.ok(await stage.evaluate(n=>n.scrollWidth<=n.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth));
 }
 await page.setViewportSize({width:320,height:740});
 await page.evaluate(()=>document.documentElement.style.fontSize="200%");
 await open.click();
 await page.waitForURL(/view=module/);
 assert.equal(new URL(page.url()).searchParams.get("memberId"),owner.id);
 assert.equal(new URL(page.url()).searchParams.get("module"),"entry/detail");
 await page.goBack();
 await open.waitFor();
 await page.waitForFunction(()=>document.activeElement?.closest(".arch-node.current")!==null);
 assert.ok(await open.evaluate(n=>document.activeElement===n));
});
test("map history remembers the inspector, scroll and minimap for each inspected service", async t=>{
 const {page,stage,side,b,cap}=await fixture(t);
 const inspect=b("Inspector");
 const search=stage.getByLabel("Search services and modules",{exact:true});
 const settled=()=>page.evaluate(async()=>{for(let i=0;i<4;i++)await new Promise(requestAnimationFrame)});
 await b("Select alpha").press("Enter");
 await stage.locator(".arch-node.current").waitFor();
 await settled();
 const entry=page.url();
 const initial=await page.evaluate(()=>localStorage.getItem("kimepop.design.1"));
 await b("Layout tools").press("Enter");
 await b("Minimap").press("Enter");
 await b("Layout tools").press("Enter");
 const top=await side.evaluate(n=>{n.scrollTop=140;return n.scrollTop});
 assert.ok(top>40,"inspector must have meaningful scroll");
 await inspect.press("Enter");
 assert.equal(await inspect.getAttribute("aria-expanded"),"false");
 await cap("hidden-inspector");
 await page.reload();
 await b("Select alpha").waitFor();
 await settled();
 assert.equal(await inspect.getAttribute("aria-expanded"),"false","reload respects a closed inspector");
 assert.ok(await side.isHidden());
 assert.ok(await stage.locator(".map-mini").isVisible());
 await search.fill("beta");
 await search.press("ArrowDown");
 await page.keyboard.press("Enter");
 await stage.locator(".arch-node.current").getByRole("button",{name:"Select beta"}).waitFor();
 await settled();
 assert.equal(await inspect.getAttribute("aria-expanded"),"true","a different service shows its own details");
 assert.equal(await side.evaluate(n=>n.scrollTop),0);
 const next=page.url();
 await page.goBack();
 await stage.locator(".arch-node.current").getByRole("button",{name:"Select alpha"}).waitFor();
 await settled();
 assert.equal(page.url(),entry);
 assert.equal(await inspect.getAttribute("aria-expanded"),"false");
 assert.equal(await search.inputValue(),"beta");
 assert.ok(await search.evaluate(n=>n===document.activeElement));
 await inspect.press("Enter");
 assert.ok(Math.abs(await side.evaluate(n=>n.scrollTop)-top)<2);
 await cap("restored-inspector");
 await page.goForward();
 await stage.locator(".arch-node.current").getByRole("button",{name:"Select beta"}).waitFor();
 await settled();
 assert.equal(page.url(),next);
 assert.equal(await search.inputValue(),"");
 assert.equal(await side.evaluate(n=>n.scrollTop),0);
 assert.equal(await page.evaluate(()=>localStorage.getItem("kimepop.design.1")),initial);
});
test("the project map keeps a usable toolbar and diagram at narrow widths and enlarged text",async t=>{
 const {page,b,cap,stage}=await fixture(t);
 await b("Select alpha").waitFor();
 const failures=[];
 for(const [width,height,scale] of [[1807,1315,1],[1440,960,1],[1120,780,1],[768,900,1],[320,740,1],[320,740,2]]){
  await page.setViewportSize({width,height});
  await page.evaluate(scale=>document.documentElement.style.fontSize=scale*100+"%",scale);
  await page.emulateMedia({colorScheme:width>1300?"dark":"light",forcedColors:width===768?"active":"none"});
  await cap("header-"+width+"-"+scale);
  const check=await stage.evaluate(stage=>{
    const vp=stage.querySelector(".map-viewport").getBoundingClientRect();
    const heading=stage.querySelector(".arch-node header");
    const box=stage.querySelector(".map-view-picker .choice");
    const title=heading.querySelector(".arch-select");
    const squeezed=title.scrollWidth>title.clientWidth+1 || title.querySelector("span").offsetHeight>parseFloat(getComputedStyle(title).lineHeight)+1;
    const centered=[...heading.querySelectorAll("button")].map(b=>{const r=b.getBoundingClientRect();return Math.round(r.top+r.height/2)});
    const rows=new Map();
    for(const el of stage.querySelectorAll(".graph-title button,.arch-main .map-bar > button,.arch-main .map-bar > .picker,.arch-main .map-bar input")){
      const r=el.getBoundingClientRect();
      if(!r.width||!r.height)continue;
      const key=Math.round(r.y+r.height/2);
      if(!rows.has(key))rows.set(key,new Set());
      rows.get(key).add(r.height);
    }
    const heights=[...rows.values()].filter(set=>set.size>1).map(set=>[...set]);
    return {heights,squeezed,offset:Math.max(...centered)-Math.min(...centered),clip:box&&box.scrollWidth>box.clientWidth+1,overflow:document.documentElement.scrollWidth>innerWidth||stage.scrollWidth>stage.clientWidth+1,top:vp.top,root:parseFloat(getComputedStyle(document.documentElement).fontSize)};
  });
  if(check.squeezed||check.offset>1||check.clip||check.heights.length||check.overflow||check.top>height-110||check.root!==16*scale)failures.push({width,height,scale,check});
 }
 assert.deepEqual(failures,[]);
});

test("a workflow on the project map opens the matching module's transitions without inventing execution data",async t=>{
 const {page,side,b,data,cap}=await fixture(t,"workflow");
 await b("Select alpha").press("Enter");
 const item=side.getByRole("button",{name:/draft → active/}).first();
 await item.waitFor();
 assert.equal(await side.getByRole("button",{name:"Refresh deliveries"}).count(),0);
 await cap("declared-workflow");
 await item.press("Enter");
 await page.waitForURL(u=>u.searchParams.has("module"));
 const destination=new URL(page.url());
 assert.equal(destination.searchParams.get("view"),"workflow");
 assert.equal(destination.searchParams.get("module"),data.modules[0].name);
 await page.getByRole("heading",{name:/Status transitions/}).first().waitFor();
 await page.goBack();
 await b("Map view · Workflows").waitFor();
 await item.waitFor();
 assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem("kimepop.design.1")).architecture),data.architecture);
});

test("logical domain on the map links exact modules and local references without adding calls",async t=>{
 const {page,data,side,cap}=await fixture(t,"",{count:11,configure:d=>{
   const a=d.architecture;
   a.services[0].domains.push("Planning");
   a.resources.find(m=>m.name==="item0").logicalDomain="Planning";
   a.resources.find(m=>m.name==="item1").logicalDomain="Operations";
   a.resources.find(m=>m.name==="entry"&&m.service==="beta").logicalDomain="Operations";
 }});
 await side.getByRole("button",{name:"Domain · All domains",exact:true}).click();
 await page.getByRole("option",{name:"Operations",exact:true}).click();
 const group=side.getByRole("region",{name:"Modules in Operations",exact:true});
 assert.equal(await group.count(),1,"Domain filter should list only explicit assignments");
 assert.equal(await group.getByRole("button",{name:"beta / entry",exact:true}).count(),1);
 assert.equal(await group.getByRole("button",{name:"alpha / entry",exact:true}).count(),0);
 assert.equal(await group.getByRole("button",{name:"alpha / item0",exact:true}).count(),0);
 const ref=group.getByRole("button",{name:"alpha / item1.itemId → item0 · Planning",exact:true});
 await ref.scrollIntoViewIfNeeded();
 await cap("domain-links");
 await side.getByText("No relationships documented",{exact:true}).waitFor();
 await ref.press("Enter");
 await page.waitForURL(/view=schema/);
 const p=new URL(page.url()).searchParams;
 assert.equal(p.get("module"),"item1");
 assert.equal(p.get("memberId"),data.architecture.services[0].id);
 assert.equal(p.get("focusField"),data.architecture.resources.find(m=>m.name==="item1").fields.itemId);
 await page.goBack();
 await ref.waitFor();
 // Back restores focus after the async map render and its next frame.
 await page.waitForFunction(key=>document.activeElement?.dataset.returnKey===key,await ref.getAttribute("data-return-key"));
 assert.equal(await ref.evaluate(el=>document.activeElement===el),true);
 await side.getByRole("button",{name:"Clear filters",exact:true}).click();
 assert.equal(await group.count(),0);
 assert.equal(data.architecture.relations.length,0);
});

test("a long domain list restores the expanded rows, exact owner and keyboard position at 320px",async t=>{
 const {page,data,side,cap}=await fixture(t,"",{count:49,viewport:{width:320,height:680},configure:d=>{
   for(const m of d.architecture.resources)if(m.service.startsWith("member-"))m.logicalDomain="Independent";
 }});
 await page.evaluate(()=>document.documentElement.style.setProperty("font-size","200%","important"));
 const choose=side.getByRole("button",{name:"Domain · All domains",exact:true});
 await choose.press("Enter");
 await page.getByRole("option",{name:"Independent",exact:true}).press("Enter");
 const group=side.getByRole("region",{name:"Modules in Independent"});
 const entries=group.getByRole("button",{name:/^member-\d+ \/ entry$/});
 assert.equal(await entries.count(),40);
 await group.getByRole("button",{name:"Show more in this domain"}).press("Enter");
 assert.equal(await entries.count(),45);
 assert.ok(await entries.nth(40).evaluate(el=>document.activeElement===el));
 const last=entries.last();
 await last.scrollIntoViewIfNeeded();
 await cap("domain-long-320");
 assert.ok(await group.evaluate(g=>g.scrollWidth<=g.clientWidth+1));
 await last.press("Enter");
 await page.waitForURL(/view=schema/);
 assert.equal(new URL(page.url()).searchParams.get("memberId"),data.architecture.services.at(-1).id);
 await page.goBack();
 await page.waitForFunction(()=>document.activeElement?.textContent.trim()==="member-49 / entry");
 assert.equal(await entries.count(),45);
 assert.ok(await last.evaluate(el=>{
   const r=el.getBoundingClientRect(),p=el.closest(".arch-side").getBoundingClientRect();
   return r.y>=Math.max(0,p.y)-1 && r.bottom<=Math.min(innerHeight,p.bottom)+1;
 }));
});

test("a logical domain keeps its owners in view even with no declared service links",async t=>{
 const {page,stage,side,b,cap}=await fixture(t,"",{count:11});
 const visible=stage.locator(".arch-node:visible");
 const selectDomain=async(label,value)=>{
  const picker=side.getByRole("button",{name:"Domain · "+label,exact:true});
  await picker.press("Enter");
  await page.getByRole("option",{name:value,exact:true}).press("Enter");
  await side.getByRole("button",{name:"Domain · "+value,exact:true}).waitFor();
 };
 await selectDomain("All domains","Independent");
 await cap("domain-independent");
 assert.equal(await visible.count(),7,"Every owner of a domain stays visible without inventing links");
 assert.equal(await b("Select alpha").isVisible(),false);
 assert.equal(await b("Select member-11").isVisible(),true);
 await side.getByText("No relationships documented",{exact:true}).waitFor();
 await selectDomain("Independent","Operations");
 assert.equal(await visible.count(),4);
 await b("Select alpha").waitFor();
 await page.reload();
 await side.getByRole("button",{name:"Domain · Operations",exact:true}).waitFor();
 assert.equal(await visible.count(),4);
 await side.getByRole("button",{name:"Clear filters",exact:true}).click();
 await b("Select member-11").waitFor();
 assert.equal(await visible.count(),11);
});

test("map views distinguish declared calls, events, data boundaries, workflows and runtime evidence",async t=>{
 const {page,b,data,cap,choice,choose,side,stage}=await fixture(t);
 await b("Select alpha").waitFor();
 await choose("API calls");
 await side.getByText("5 of 9 relationships",{exact:true}).waitFor();
 assert.equal(new URL(page.url()).searchParams.get("lens"),"api");
 assert.match(await side.innerText(),/Proposed/);
 await choose("Event flows");
 await side.getByText("2 of 9 relationships",{exact:true}).waitFor();
 assert.equal(await stage.locator(".arch-node:visible").count(),3);
 assert.match(await side.innerText(),/order.sent/);
 await cap("events");
 await page.goBack();
 await b("Map view · API calls").waitFor();
 await page.reload();
 await b("Map view · API calls").waitFor();
 await choose("Module relationships");
 await b("Select alpha").click();
 await side.getByText(/item1\.itemId → item0/).first().waitFor();
 assert.equal(await side.getByText(/entry\.rating →/).count(),0);
 await choose("Database ownership");
 await side.getByText(/PostgreSQL/).first().waitFor();
 assert.match(await side.innerText(),/25 modules/);
 await cap("database");
 await choose("Identity and access");
 await side.getByText(/entry:read/).first().waitFor();
 await choose("Workflows");
 await side.getByText(/draft → active/).first().waitFor();
 await choose("External integrations");
 await side.getByText(/carrier.*delivery/).first().waitFor();
 await choose("Observed traffic");
 assert.match(await side.innerText(),/workspace|saved service/i);
 assert.equal(await stage.locator(".arch-links path").count(),0);
 await choice().press("Enter");
 await page.keyboard.press("Escape");
 assert.equal(await page.getByRole("option").count(),0);
 assert.equal(await choice().evaluate(n=>n===document.activeElement),true);
 assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem("kimepop.design.1")).architecture),data.architecture);
});

test("deployment units collapse together and allow scoped discovery without changing the design",async t=>{
 const {page,b,data,cap,choose,side,stage}=await fixture(t);
 await b("Select alpha").waitFor();
 await choose("Deployment units");
 const toggle=b("Regional office · 3 services");
 await toggle.waitFor();
 assert.equal(await toggle.getAttribute("aria-expanded"),"true");
 await toggle.press("Enter");
 assert.equal(await toggle.getAttribute("aria-expanded"),"false");
 assert.equal(await stage.locator(".arch-node:visible").count(),10);
 assert.match(await side.innerText(),/3 services hidden/);
 await cap("group-folded");
 await page.reload();
 await toggle.waitFor();
 assert.equal(await toggle.getAttribute("aria-expanded"),"false");
 const search=page.getByLabel("Search services and modules",{exact:true});
 await search.fill("beta");
 await search.press("ArrowDown");
 await page.keyboard.press("Enter");
 await side.getByRole("heading",{name:"beta",exact:true}).first().waitFor();
 assert.equal(await toggle.getAttribute("aria-expanded"),"true");
 assert.equal(await b("Select beta").isVisible(),true);
 assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem("kimepop.design.1")).architecture),data.architecture);
 await cap("group-reopened");
});

test("missing, repeated, conflicting and unknown views fail closed",async t=>{
 const {page,url,b}=await fixture(t);
 // Establish a working map first. Navigating away before its modules have
 // loaded can cancel the import and never exercise clearing a real selection.
 await b("Select alpha").waitFor();
 assert.ok(await page.locator(".arch-node").count() > 1);
 for(const suffix of ["&lens=","&lens=api&lens=event","&lens=api&catalogue=services","&lens=constructor","&lens=unknown"]){
   await page.goto(url+suffix);
   await page.getByText("Selection unavailable",{exact:true}).waitFor();
   assert.equal(await page.locator(".arch-node").count(),0);
 }
});
