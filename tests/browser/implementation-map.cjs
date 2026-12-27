const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");
const runtimeList = process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"];
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

for (const runtime of runtimeList) test(runtime + " catalogue links a policy, reviews drift and unlinks without removing code", {timeout: 120000}, async t => {
  const app = await setup(t, runtime);
  const rel = runtime === "node" ? "src/modules/product/policies/product.policy.js" : "internal/modules/product/hooks.go";
  const file = path.join(app.root, "services/catalog", rel);
  fs.appendFileSync(file, "\n// Reviewed by the inventory team\n");
  // Exceed both the 40-file editor page and the 50-row unlinked file page.
  const extras = Array.from({length:52},(_,i)=>path.posix.join(path.posix.dirname(rel),
    "kp_review_"+String(i).padStart(2,"0")+path.extname(rel)));
  for(const extra of extras)fs.writeFileSync(path.join(app.root,"services/catalog",extra),
    runtime==="node"?"// Local policy\n":"package product\n", {flag:"wx"});
  const view = await app.read();
  const { architecture } = await app.request("/architecture", { revision: view.revision });
  const {scenario}=await import("../../examples/designer/scenario.mjs");
  const supplier=architecture.resources.find(m=>m.service==="vendors");
  const service=name=>architecture.services.find(s=>s.name===name).id;
  architecture.relations = [{...scenario().architecture.relations[0],contract:"previewTotals",proposal:true,
    from:service("catalog"),to:service("vendors"),resource:supplier.id,field:supplier.fields.name}];
  architecture.requirements = [{ id:"Return.1", module:"product", service:"catalog", test:"", rule:"", operation:"",
    workflow:"", owner:"Inventory", criteria:"Restrict return approvals to reviewers." }];
  await app.apply(await app.review(view, { operation:"architecture", architecture }));
  const source = () => JSON.parse(fs.readFileSync(path.join(app.root,"project.kimepop.json"))).requirements[0].implementation;
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900},colorScheme:"dark",reducedMotion:"reduce"});
  if(process.env.KP_AXE)await page.addInitScript({path:process.env.KP_AXE});
  const errors = [];
  page.on("pageerror", e => errors.push(e.name));
  page.setDefaultTimeout(9000);
  const session = await app.pick();
  const url = app.origin+"/?view=workspace&map=architecture&catalogue=implementations&projectId="+architecture.project.id+"#project="+session;
  const button = (name,scope=page) => scope.getByRole("button",{name,exact:true}).first();
  const dialog = page.locator("dialog[open]").last();
  async function checkDependency(width) {
    const choices=await dialog.locator(".control .picker").evaluateAll(buttons=>buttons.map(control=>{
      const text=control.querySelector(".choice"),box=control.getBoundingClientRect();
      return {heading:text.textContent,top:box.top,height:box.height,
        overflow:Math.max(text.scrollWidth-text.clientWidth,text.scrollHeight-text.clientHeight)};
    }));
    assert.equal(choices.length,2);
    assert.match(choices[1].heading,/^catalog → vendors · previewTotals · 1 · Proposed$/);
    t.diagnostic("Picker sizes "+runtime+" "+width+" "+JSON.stringify(choices.map(({top,height,overflow})=>({top,height,overflow}))));
    assert.ok(choices.every(c=>c.overflow<=1),"Show the dependency name, version and proposal state at "+width);
    if(Math.abs(choices[0].top-choices[1].top)<1)assert.equal(choices[0].height,choices[1].height);
  }
  const shot = async name => {
    if (process.env.KP_EVIDENCE) await page.screenshot({path:path.join(process.env.KP_EVIDENCE,"implementation-"+runtime+"-"+name+".png")});
    const metrics = await page.evaluate(async()=>{
      const root = document.querySelector("dialog[open]") || document.querySelector(".project-catalogue");
      const visible = [...root.querySelectorAll("button,input,.body,.source-line,.source-version,.implementation-files,header,footer")]
        .filter(e=>e.clientWidth&&e.type!=="checkbox");
      const axe=window.axe && await window.axe.run(root,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}});
      const ids=[...document.querySelectorAll("[id]")].map(e=>e.id);
      return {
        overflow:visible.filter(el=>el.scrollWidth>el.clientWidth+1).map(e=>e.className||e.tagName),
        duplicate:ids.length-new Set(ids).size,
        violations:(axe?.violations||[]).map(v=>v.id),
      };
    });
    assert.deepEqual(metrics,{overflow:[],duplicate:0,violations:[]},name+" "+JSON.stringify(metrics));
  };
  const save = async (interrupt=false) => {
    await button("Review architecture").click();
    const apply = button("Save architecture",dialog);
    await apply.waitFor();
    assert.ok((await dialog.innerText()).includes("Return.1"));
    if(interrupt){
      const receipts=[], checks=[];
      const drop = async route=>{
        const id=route.request().postDataJSON().id;
        receipts.push(id);
        if(receipts.length===1)assert.equal((await route.fetch()).status(),200);
        await route.abort();
      };
      const track = req=>{if(req.url().endsWith("/apply/status"))checks.push(req.postDataJSON().id)};
      page.on("request",track);
      await page.route("**/apply",drop);
      await apply.click();
      await button("Check status",dialog).waitFor();
      await shot("uncertain");
      await page.reload();
      await button("Check status",dialog).click();
      await dialog.getByText("Workspace updated.",{exact:true}).waitFor();
      await button("Done",dialog).click();
      await page.unroute("**/apply",drop);
      page.off("request",track);
      assert.equal(receipts.length,1);
      assert.deepEqual(checks,receipts);
      assert.ok(receipts[0]);
    }else{
      const response = page.waitForResponse(r => r.url().endsWith("/apply"));
      await apply.click();
      assert.equal((await response).status(),200);
    }
    await page.goto(url);
  };
  let attempts=0;
  const outage=route=>{
    if(route.request().postDataJSON().implementations && ++attempts===1)return route.abort("failed");
    return route.continue();
  };
  await page.route("**/architecture",outage);
  await page.goto(url);
  await page.getByText("Could not check source files",{exact:true}).waitFor();
  await button("Check again").press("Enter");
  const edit = button("Link source for Return.1");
  await edit.waitFor();
  assert.equal(attempts,2);
  await page.unroute("**/architecture",outage);
  for(const width of [1440,1024,768,450,320,1440]){
    await page.setViewportSize({width,height:900});
    const controls=await page.locator(".source-search").evaluate(root=>{
      const controls=[...root.querySelectorAll("button,input")].map(e=>e.getBoundingClientRect());
      return controls.every(c=>c.left>=0&&c.right<=innerWidth+1&&controls.every(p=>Math.abs(c.y-p.y)>1||p.height===c.height));
    });
    assert.ok(controls,"matched, reachable controls at "+width);
  }
  await shot("unlinked");
  const filter=page.getByRole("searchbox",{name:"Find source links"});
  await filter.fill("nothing-here");
  await page.getByText("No matching results",{exact:true}).waitFor();
  await button("Clear search").press("Enter");
  assert.equal(await filter.inputValue(),"");
  assert.ok(await filter.evaluate(el=>document.activeElement===el));
  await button("Show · Requirements").press("Enter");
  await page.getByRole("option",{name:"Unlinked files",exact:true}).click();
  const rows=page.locator(".project-catalogue .source-line");
  for(const [width,height,size] of [[320,480,200],[768,720,100],[1440,900,100]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(s=>document.documentElement.style.fontSize=s+"%",size);
    await filter.fill("");
    await filter.fill("kp_review_");
    assert.equal(await rows.count(),50);
    await button("Show more").press("Enter");
    assert.equal(await rows.count(),52);
    assert.ok((await rows.last().innerText()).includes(extras.at(-1)));
    await shot("more-"+width);
    const first=await rows.nth(50).evaluate(el=>{
      const box=el.getBoundingClientRect(), css=getComputedStyle(el);
      const top=document.querySelector("#top").getBoundingClientRect();
      const main=document.querySelector("#editor").getBoundingClientRect();
      const start=node=>node.getBoundingClientRect().left+parseFloat(getComputedStyle(node).paddingLeft);
      return {focus:document.activeElement===el,ring:css.outlineStyle!=="none"&&parseFloat(css.outlineWidth)>=2,
        aligned:Math.abs(start(el.querySelector("code"))-start(el.querySelector("p")))<1,
        top:Math.round(box.top),bottom:Math.round(box.bottom),header:Math.round(top.bottom),
        start:Math.round(main.top),end:Math.round(main.bottom)};
    });
    t.diagnostic("First appended file "+runtime+" "+width+" "+JSON.stringify(first));
    assert.ok(first.focus,"Show more must move keyboard focus to the first newly revealed file");
    assert.ok(first.ring,"a programmatically focused file has a visible focus cue");
    assert.ok(first.aligned,"file text and owner should start on the same track");
    assert.ok(first.top>=Math.max(first.start,first.header)-1&&first.bottom<=Math.min(first.end,height)+1,
      "the newly revealed file is fully visible below the header");
  }
  await button("Show · Unlinked files").press("Enter");
  await page.getByRole("option",{name:"Requirements",exact:true}).click();
  await button("Add requirement").press("Enter");
  await button("Save requirement",dialog).waitFor();
  await button("Cancel",dialog).press("Enter");
  await dialog.waitFor({state:"detached"});
  assert.equal(await rows.count(),1);
  await filter.fill("Return.1");
  await button("Service map").click();
  await page.waitForURL(url=>!url.searchParams.has("catalogue"));
  await page.goBack();
  await edit.waitFor();
  assert.equal(await filter.inputValue(),"Return.1");
  await edit.press("Enter");
  await button("Cancel",dialog).press("Enter");
  await dialog.waitFor({state:"detached"});
  assert.ok(await edit.evaluate(el=>document.activeElement===el));
  await edit.press("Enter");
  const kind=button("Behavior · Business rule",dialog);
  await kind.press("Enter");
  await page.keyboard.press("Escape");
  assert.equal(await kind.evaluate(e=>document.activeElement===e),true);
  await kind.click();
  await page.getByRole("option",{name:"Access policy",exact:true}).click();
  await button("Dependency · No dependency",dialog).press("Enter");
  await page.getByRole("option",{name:/^catalog → vendors · previewTotals .*Proposed$/}).press("Enter");
  const find = dialog.getByRole("searchbox",{name:"Find source files"});
  await find.fill("unknown");
  await dialog.getByText("No matching files",{exact:true}).waitFor();
  await button("Clear search",dialog).press("Enter");
  assert.equal(await find.inputValue(),"");
  assert.ok(await find.evaluate(el=>el===document.activeElement));
  await find.fill("kp_review_");
  assert.equal(await dialog.getByRole("checkbox").count(),40);
  await button("Show more files",dialog).press("Enter");
  assert.equal(await dialog.getByRole("checkbox").count(),52);
  assert.ok(await dialog.getByRole("checkbox").nth(40).evaluate(el=>el===document.activeElement));
  const last=dialog.getByRole("checkbox",{name:extras.at(-1),exact:true});
  await last.press("Space");
  assert.ok(await last.isChecked());
  await button("Remove "+extras.at(-1),dialog).press("Enter");
  assert.ok(!(await last.isChecked()));
  assert.ok(await find.evaluate(el=>el===document.activeElement));
  assert.ok(await button("Save links",dialog).isDisabled());
  await find.fill(rel);
  const select = dialog.getByRole("checkbox",{name:rel,exact:true});
  await select.press("Space");
  assert.ok(await select.isChecked());
  await page.keyboard.press("Escape");
  await button("Keep editing").click();
  assert.equal(await find.inputValue(),rel);
  assert.ok(await select.isChecked());
  assert.equal(source(),undefined);
  await shot("link");
  await checkDependency(1440);
  await button("Save links",dialog).click();
  const review=button("Review source for Return.1");
  await review.waitFor();
  assert.equal(await filter.inputValue(),"Return.1");
  assert.equal(await review.evaluate(node=>node===document.activeElement),true);
  await save(true);
  assert.equal(source().kind,"policy");
  assert.equal(source().dependency,"relation:"+architecture.relations[0].id);
  assert.deepEqual(source().files,[{path:rel,sha256:digest(file)}]);
  await page.getByText("Files match",{exact:true}).first().waitFor();
  fs.appendFileSync(file,"\n// Additional review\n");
  const before = digest(file);
  // A new fragment alone is a same-document navigation. Read the updated
  // service bytes through the original authorized workspace on reload.
  await page.reload();
  await page.getByText("Source changed",{exact:true}).first().waitFor();
  await page.emulateMedia({colorScheme:"light"});
  await page.setViewportSize({width:768,height:800});
  await shot("changed");
  await button("Review source for Return.1").click();
  await checkDependency(768);
  await button("Use current version",dialog).click();
  await button("Save links",dialog).click();
  await save();
  assert.equal(source().files[0].sha256,before);
  await page.setViewportSize({width:320,height:700});
  await page.emulateMedia({forcedColors:"active"});
  await page.evaluate(()=>document.documentElement.style.fontSize="32px");
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).fontSize),"32px");
  await button("Review source for Return.1").click();
  await find.waitFor();
  await shot("narrow");
  await checkDependency(320);
  const fits = await dialog.evaluate(d => Array.from(d.querySelectorAll(".body, .implementation-files, footer")).every(node=>node.scrollWidth<=node.clientWidth+1));
  assert.ok(fits,"the drawer should fit at 320px with enlarged text");
  await button("Unlink source",dialog).click();
  assert.ok((await dialog.innerText()).includes(rel));
  await button("Cancel",dialog).press("Enter");
  assert.ok(await select.isChecked());
  await button("Unlink source",dialog).click();
  await button("Unlink 1 file",dialog).click();
  assert.equal(source().files.length,1);
  await save();
  assert.equal(source(),undefined);
  assert.equal(digest(file),before);
  assert.deepEqual(errors,[]);
});
