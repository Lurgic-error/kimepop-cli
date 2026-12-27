const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { gzipSync } = require("node:zlib");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const { workflowNetwork, topic, eventId, owners } = require("../fixtures/workflow-network.cjs");

test("100-owner map selects, pauses and restores one of 5,000 status events without changing overlapping effects", { timeout:240000 }, async t => {
  const { readDesign } = await import("../../gui/web/design.mjs");
  const draft = await workflowNetwork();
  const raw = JSON.stringify(draft);
  const a = draft.architecture;
  const packed = { packed:2, index:{name:a.project.name,runtime:draft.runtime,count:100},
    size:Buffer.byteLength(raw),data:gzipSync(raw).toString("base64") };
  const server = await host({ port:0, chooseFolder:null });
  t.after(()=>server.close());
  const browser = await browserType.launch();
  t.after(()=>browser.close());
  const page = await browser.newPage({ viewport:{width:1440,height:940},colorScheme:"dark",reducedMotion:"reduce" });
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on("pageerror", e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await page.addInitScript(data=>{
    // Never reseed a missing draft after the first visit. Subsequent visits
    // must load the editor's own persisted changes.
    if (sessionStorage.getItem("networkSeeded")) return;
    sessionStorage.setItem("networkSeeded","yes");
    localStorage.setItem("kimepop.design.1",JSON.stringify(data));
  },packed);
  const origin = "http://127.0.0.1:"+server.address().port;
  const url = origin+"/?view=architecture";
  const owner = a.services.find(s=>s.name===owners[99]);
  const claim = a.resources.find(m=>m.service===owner.name);
  const selected = eventId(99,47);
  const button = (name,root=page)=>root.getByRole("button",{name,exact:true}).first();
  const dialog = page.getByRole("dialog",{name:"Edit integration",exact:true});
  const side = page.locator(".arch-side");
  const edit = button("Edit integration",side);
  const count = n=>page.getByText(n+" of 5000 relationships",{exact:true});
  const capture = async name=>{
    if (process.env.KP_EVIDENCE) await page.screenshot({path:path.join(process.env.KP_EVIDENCE,name+".png")});
  };
  const info = { rawBytes:packed.size, engine:browserType.name(), version:browser.version() };
  const elapsed = start=>Math.round(performance.now()-start);
  async function inspect(enabled) {
    await edit.waitFor();
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("node"),owner.id);
    assert.equal(params.get("edge"),selected);
    await side.getByRole("heading",{name:topic(99,47),exact:true}).waitFor();
    const description = await side.innerText();
    assert.ok(description.includes("owner099 → "+topic(99,47)+" → owner098"));
    assert.ok(description.includes(enabled?"Source definition":"Disabled"));
  }
  async function change(enabled) {
    const start = performance.now();
    await edit.click();
    await dialog.waitFor();
    await dialog.getByRole("button",{name:"When status changes · submitted → approved",exact:true}).waitFor();
    await button("Map fields",dialog).press("Enter");
    await button("Delivery policy",dialog).press("Enter");
    const active = dialog.getByLabel("Enable delivery",{exact:true});
    assert.equal(await active.isChecked(),!enabled);
    await active.press("Space");
    assert.equal(await active.isChecked(),enabled);
    await button("Review integration",dialog).press("Enter");
    await button("Save integration",dialog).waitFor();
    assert.ok((await dialog.innerText()).includes(enabled?"Enable delivery":"Disable delivery"));
    await button("Save integration",dialog).click();
    await dialog.waitFor({state:"detached"});
    await inspect(enabled);
    info[enabled?"restoreMs":"pauseMs"] = elapsed(start);
    const downloaded = page.waitForEvent("download");
    await button("Save design").click();
    const design = readDesign(fs.readFileSync(await (await downloaded).path(),"utf8"));
    assert.equal(design.architecture.integrations.length,5000);
    const expected = a.integrations.map(l=>l.id===selected?{...l,enabled}:l);
    assert.ok(isDeepStrictEqual(design.architecture.integrations,expected),"Download must preserve the full contract list with the one reviewed state.");
    assert.ok(isDeepStrictEqual(design.modules.map(m=>m.behavior),draft.modules.map(m=>m.behavior)),"Workflow rules and guards must survive both edits.");
    const reload = performance.now();
    await page.reload();
    await inspect(enabled);
    info[enabled?"restoreReloadMs":"pauseReloadMs"] = elapsed(reload);
  }
  await page.goto(url);
  await count(5000).waitFor();
  Object.assign(info,await page.evaluate(()=>({
    readyMs:Math.round(performance.now()), services:document.querySelectorAll(".arch-node").length,
    rows:document.querySelectorAll(".arch-list .arch-row").length,
    paths:document.querySelectorAll(".arch-links path").length,
  })));
  assert.equal(info.services,100);
  assert.ok(info.rows>0 && info.rows<=50,"Only the visible page of edges should be mounted.");
  const start = performance.now();
  await page.getByLabel("Filter relationships",{exact:true}).fill(topic(99,47));
  await count(1).waitFor();
  info.queryMs = elapsed(start);
  const row = page.locator(".arch-list").getByRole("button",{name:/owner99\.event47/});
  await row.press("Enter");
  await inspect(true);
  info.selectMs = elapsed(start);
  await capture("approval-selected");
  await change(false);
  await capture("approval-paused");
  // An exact duplicate, a disjoint case and a wildcard share the same
  // destination. The disabled row remains visible for review.
  const paused = page.url();
  await page.goto(url+"&"+new URLSearchParams({projectId:a.project.id,node:owner.id,resource:claim.id,deliveries:"transitions"}));
  const detail = page.getByRole("dialog",{name:"Transition deliveries",exact:true});
  await detail.waitFor();
  assert.ok((await detail.innerText()).includes("owner099.claim"));
  const cases = [[1440,"approved"],[768,"returned"],[320,"approved"]];
  if (browserType.name()==="chromium") cases.push([320,"returned",true]);
  info.layouts = [];
  for (const [width,to,forced=false] of cases) {
    await page.setViewportSize({width,height:850});
    await page.emulateMedia({colorScheme:width===1440?"dark":"light",reducedMotion:"reduce",forcedColors:forced?"active":"none"});
    await page.evaluate(n=>document.documentElement.style.fontSize=n===320?"200%":"",width);
    const variant = width+(forced?"-forced":"");
    const trigger = detail.getByRole("button",{name:/^Completed transition ·/});
    await trigger.scrollIntoViewIfNeeded();
    if (width===768) await trigger.click();
    else await trigger.press("Enter");
    const option = page.getByRole("option",{name:"submitted → "+to,exact:true});
    await capture("transitions-"+variant);
    if (width===768) await option.click();
    else await option.press("Enter");
    const links = a.integrations.filter(l=>l.source===owner.name&&(!l.transition||l.transition[0]==="submitted"&&l.transition[1]===to));
    const text = await detail.innerText();
    assert.deepEqual(text.match(/delivery-\d+-\d+/g),links.map(l=>l.id));
    assert.equal(await detail.getByText("Disabled",{exact:true}).count(),to==="approved"?1:0);
    assert.equal(await detail.getByText("Enabled",{exact:true}).count(),links.length-(to==="approved"?1:0));
    await trigger.scrollIntoViewIfNeeded();
    await trigger.press("Enter");
    await page.keyboard.press("Escape");
    assert.equal(await trigger.getAttribute("aria-expanded"),"false");
    assert.ok(await trigger.evaluate(el=>document.activeElement===el));
    await capture("selected-"+variant);
    const label = await trigger.locator(".choice").evaluate(el=>({
      width:el.clientWidth,content:el.scrollWidth,height:el.clientHeight,full:el.scrollHeight,
    }));
    const last = button("Edit for all transitions",detail);
    await last.scrollIntoViewIfNeeded();
    assert.ok(await last.isVisible());
    assert.ok(await detail.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.body.scrollWidth<=innerWidth+1));
    await capture("effects-"+variant);
    const wordLines = await last.locator("span").evaluate(el=>{
      const range = document.createRange();
      range.setStart(el.firstChild,el.textContent.indexOf("transitions"));
      range.setEnd(el.firstChild,el.textContent.length);
      return new Set([...range.getClientRects()].filter(r=>r.width>0).map(r=>Math.round(r.top))).size;
    });
    const geometry = await detail.evaluate(el=>{
      const box = n=>n.getBoundingClientRect();
      const header = el.querySelector("header"), body = el.querySelector(".body");
      const [first,second] = [...el.querySelector(".link-actions").children].map(box);
      const group = el.querySelector(".link-group");
      const [head,timing,buttons] = [...group.children].map(box);
      return {
        actionHeights:[first.height,second.height],
        uniformRows:[timing,buttons].every(n=>n.left===head.left&&n.right===head.right),
        gap:getComputedStyle(group).rowGap,dividers:[timing.top-head.bottom,buttons.top-timing.bottom],
        headerGap:box(body).top-box(header).bottom,
        headerContrast:getComputedStyle(el).backgroundColor!==getComputedStyle(body).backgroundColor,
      };
    });
    info.layouts.push({width,forced,label,wordLines,geometry});
    assert.ok(label.content<=label.width+1 && label.full<=label.height+1,
      "Show the entire selected transition at "+variant+" "+JSON.stringify({label,wordLines}));
    assert.equal(wordLines,1,"Keep the last word intact at "+variant);
    assert.equal(geometry.actionHeights[0],geometry.actionHeights[1]);
    assert.ok(geometry.uniformRows);
    // Firefox reports fractional screen coordinates after a deep scroll.
    assert.equal(geometry.gap,"1px");
    assert.ok(geometry.dividers.every(px=>Math.abs(px-1)<0.001));
    // A wheel scroll can move the focused picker out of its dialog's
    // viewport. Use a real key event, without Playwright refocusing it.
    assert.ok(await trigger.evaluate(el=>document.activeElement===el && el.getBoundingClientRect().bottom<0));
    await page.keyboard.press(width===768?"Enter":"ArrowDown");
    const popup = detail.getByRole("listbox",{name:"Completed transition",exact:true});
    await popup.waitFor();
    const bounds = await popup.evaluate(el=>{
      const picker = el.closest("dialog").querySelector(".picker[aria-expanded=true]").getBoundingClientRect();
      const list = el.closest(".options").getBoundingClientRect();
      return {top:list.top,bottom:list.bottom,left:list.left,right:list.right,
        caretOffset:Math.max(Math.abs(list.left-picker.left),Math.abs(list.right-picker.right)),
        focused:el.contains(document.activeElement),triggerTop:picker.top,triggerBottom:picker.bottom};
    });
    await capture("reopened-"+variant);
    assert.ok(bounds.top>=0 && bounds.bottom<=850 && bounds.left>=0 && bounds.right<=width &&
      bounds.triggerTop>=0 && bounds.triggerBottom<=850 && bounds.caretOffset<=1 && bounds.focused,
      "Reopen the keyboard picker beside its visible trigger "+JSON.stringify(bounds));
    await page.keyboard.press("Escape");
    assert.ok(await trigger.evaluate(el=>document.activeElement===el));
    info.layouts.at(-1).reopened=bounds;
    if (forced) {
      await detail.evaluate(el=>{el.scrollTop=0;el.querySelector(".body").scrollTop=0});
      await capture("forced-header");
      assert.ok(geometry.headerContrast && geometry.headerGap===1,
        "Keep a visible header divider when forced colors remove shadows "+JSON.stringify(geometry));
    }
  }
  await page.emulateMedia({forcedColors:"none"});
  await page.keyboard.press("Escape");
  await detail.waitFor({state:"detached"});
  await page.setViewportSize({width:1440,height:940});
  await page.goto(paused);
  await inspect(false);
  await change(true);
  await capture("approval-restored");
  t.diagnostic(JSON.stringify(info));
  if (process.env.KP_EVIDENCE) fs.writeFileSync(path.join(process.env.KP_EVIDENCE,"event-network.json"),JSON.stringify(info,null,2)+"\n");
});
