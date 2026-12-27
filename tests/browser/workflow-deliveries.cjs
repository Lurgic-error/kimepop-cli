const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { unzipSync } = require("fflate");
const host = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");

const field = name => ({ name, type: "string", arg: "", array: false, required: true });
async function launch(t, runtime, prepare) {
  const draft = {
    version: 1, name: "orders", runtime, database: "sqlite", nodeDatabase: "sqlite", enterprise: false,
    modules: [
      { name: "purchase", domain: "", statuses: [], fields: [field("label")] },
      { name: "order", domain: "", fields: [field("code")], statuses: ["open","held","released"],
        behavior: { transitions: { open: ["held"], held: ["released"], released: [] } } },
      { name: "invoice", domain: "", service: "invoicing", statuses: [], fields: [field("reference")] },
    ],
  };
  if (prepare) await prepare(draft);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-effects-"));
  const root = path.join(dir, "orders");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = await host({ port: 0, chooseFolder: async () => root });
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 940 }, colorScheme: runtime === "go" ? "dark" : "light", reducedMotion: "reduce",
  });
  page.setDefaultTimeout(16000);
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(d => {
    if (!location.hash && !localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, draft);
  await page.goto(origin + "/?view=workflow&module=order");
  const button = (name, root = page) => root.getByRole("button", { name, exact: true }).first();
  const detail = page.getByRole("dialog", { name: "Transition deliveries", exact: true });
  const current = page.locator("dialog[open]").last();
  const choose = async (name, value) => {
    await current.getByRole("button", { name: new RegExp("^" + name + " ·") }).first().press("Enter");
    await page.getByRole("option", { name: value, exact: true }).press("Enter");
  };
  const cap = async name => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-effect-" + name + ".png") });
  };
  async function start() {
    await page.getByRole("heading", { name: /Status transitions/ }).first().waitFor();
    const open = button("Transition deliveries");
    assert.equal(await open.count(), 1, "Expose after-commit deliveries from the workflow module.");
    await open.press("Enter");
    await detail.waitFor();
    assert.match(await detail.innerText(), /orders\.order/);
    await choose("Completed transition", "open → held");
  }
  return { origin, root, page, button, detail, current, choose, cap, start };
}

for (const runtime of ["go","node"]) test(runtime + " configures a delivery for one workflow path and reviews the existing workspace", {timeout:240000}, async t => {
  const { origin, root, page, button, detail, current, choose, cap, start } = await launch(t, runtime);
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).architecture);
  await start();
  assert.match(await detail.innerText(), /No deliveries/);
  const url = new URL(page.url());
  assert.equal(url.searchParams.get("view"), "architecture");
  const a = await read();
  assert.equal(url.searchParams.get("resource"), a.resources.find(m=>m.name==="order").id);
  await cap("empty");
  await button("Add delivery", detail).click();
  assert.match(await current.innerText(), /open → held/);
  assert.equal(await current.getByRole("button", {name:/^Source module ·/}).count(), 0);
  await choose("Target service", "invoicing");
  await button("Map fields", current).click();
  await choose("Source for reference", "code");
  await button("Delivery policy", current).click();
  await current.getByLabel("Retries", {exact:true}).fill("4");
  await current.getByLabel("Enable delivery", {exact:true}).check();
  await button("Review integration", current).click();
  assert.match(await current.innerText(), /open → held/);
  await button("Save integration", current).click();
  await detail.waitFor({state:"detached"});
  const link = (await read()).integrations[0];
  assert.equal(link.sourceModule, "order");
  assert.equal(link.trigger, "changeStatus");
  assert.equal(link.retries, 4);
  assert.deepEqual(link.transition, ["open","held"]);
  await page.goBack();
  await start();
  assert.match(await detail.innerText(), /invoicing\.invoice/);
  assert.match(await detail.innerText(), /4 retries/);
  await choose("Completed transition", "held → released");
  assert.doesNotMatch(await detail.innerText(), /invoicing\.invoice/);
  await choose("Completed transition", "open → held");
  for (const width of [1440,768,320]) {
    await page.setViewportSize({width,height:810});
    await page.evaluate(n=>document.documentElement.style.fontSize=n===320?"200%":"", width);
    await button("Edit delivery", detail).scrollIntoViewIfNeeded();
    assert.ok(await detail.evaluate(d=>[d,d.querySelector(".body"),...d.querySelectorAll("button")].every(n=>n.scrollWidth <= n.clientWidth + 1)));
    await cap(width);
  }
  await page.setViewportSize({width:1440,height:940});
  await page.evaluate(()=>document.documentElement.style.fontSize="");
  await page.keyboard.press("Escape");
  await detail.waitFor({state:"detached"});
  const archive = page.waitForEvent("download", {timeout:120000}).catch(()=>undefined);
  const generation = page.waitForResponse(origin+"/generate",{timeout:120000});
  await button("Generate project").click();
  const response = await generation;
  if (!response.ok()) await cap("generation-failed");
  assert.equal(response.status(),200);
  const download = await archive;
  assert.ok(download,"No project archive was downloaded.");
  const output = unzipSync(fs.readFileSync(await download.path()));
  for (const [name, value] of Object.entries(output)) {
    const file = path.resolve(path.dirname(root), name);
    assert.ok(file.startsWith(root + path.sep));
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, value);
  }
  const source = name => JSON.parse(fs.readFileSync(path.join(root,name))).integrations[0];
  const file = "project.kimepop.json";
  assert.deepEqual(source(file), link);
  const parent = await page.evaluate(async()=> (await (await fetch("/choose", {
    method:"POST",headers:{"Content-Type":"application/json"},body:"{}",
  })).json()).session);
  assert.ok(parent);
  await page.goto(origin + "/?view=workspace&member=orders#project=" + parent);
  await button("Open orders").click();
  await page.waitForURL(u=>u.searchParams.get("view")==="overview" && !!u.hash);
  // The URL changes before the new member's /project read resolves.
  // Wait for that session to mount before loading its Workflow link.
  await button("All services").waitFor();
  await page.goto(origin + "/?view=workflow&module=order" + new URL(page.url()).hash);
  const member = page.url();
  const effects = button("Transition deliveries");
  await button("Edit transitions from released").press("Enter");
  await current.getByRole("checkbox",{name:"open",exact:true}).check();
  await button("Save transitions",current).click();
  await button("Undo").waitFor();
  await effects.press("Enter");
  await page.getByText(/save the workflow before configuring a delivery/).waitFor();
  assert.ok(page.url()===member && !await detail.isVisible());
  await button("Undo").press("Enter");
  await button("Redo").waitFor();
  assert.doesNotMatch(await page.locator("#notice").textContent(),/Review source changes to apply/);
  assert.equal(await page.locator(".draft-state").textContent(),"Project open");
  await button("Redo").press("Enter");
  await button("Undo").waitFor();
  assert.equal(await page.locator(".draft-state").textContent(),"Unapplied changes");
  assert.match(await page.locator("#notice").textContent(),/Review source changes to apply/);
  await button("Undo").press("Enter");
  await button("Redo").waitFor();
  assert.doesNotMatch(await page.locator("#notice").textContent(),/Review source changes to apply/);
  const contract = path.join(root,"services/orders/integrations/contracts.json");
  const saved = fs.readFileSync(contract);
  fs.appendFileSync(contract,"\n");
  try {
    await effects.click();
    const warning = page.getByText(/service changed.*[Rr]eopen/);
    await warning.waitFor();
    assert.ok(page.url()===member && !await detail.isVisible());
    assert.deepEqual(source(file), link);
    for (const width of [320,520,640,768,1024,1440]) {
      await page.setViewportSize({width,height:940});
      await page.evaluate(n=>document.documentElement.style.fontSize=n===320?"200%":"",width);
      await warning.scrollIntoViewIfNeeded();
      await cap(width===1440?"outdated":"outdated-"+width);
      const inset = await warning.evaluate(el=>{
        const text = document.createRange();
        text.selectNodeContents(el);
        const group = el.parentElement.querySelector(".workflow-diagram .flow-picker");
        const label = group.querySelector("span");
        const picker = group.querySelector("button.picker");
        // Narrow cards keep the accessible name and hide the inline label.
        // Compare the first visible text or control, never a hidden label.
        const first = label.getBoundingClientRect().width > 1 ? label : picker;
        return {
          width: picker.getBoundingClientRect().width,
          offset: text.getBoundingClientRect().x - first.getBoundingClientRect().x,
        };
      });
      assert.ok(inset.width > 1, "The workflow status picker must remain visible.");
      assert.ok(Math.abs(inset.offset)<=1, "Align the warning with the status picker at "+width+"px. Offset "+inset.offset);
      if (width === 320) {
        const controls = await effects.evaluate(el => [...el.closest("header").querySelectorAll("button")].map(b => {
          const {x, y, width, height} = b.getBoundingClientRect();
          return {x, y, width, height, fits:b.scrollWidth <= b.clientWidth + 1};
        }));
        const [files, deliveries, initial, add] = controls;
        assert.equal(controls.length, 4);
        assert.ok(controls.every(b => b.fits && b.height >= 44), JSON.stringify(controls));
        assert.deepEqual([files.y, files.height], [deliveries.y, deliveries.height], "Keep Workflow files alongside Transition deliveries");
        assert.deepEqual([initial.y, initial.height], [add.y, add.height]);
        assert.deepEqual([files.x, files.width, deliveries.x, deliveries.width], [initial.x, initial.width, add.x, add.width]);
      }
    }
  } finally {
    fs.writeFileSync(contract,saved);
  }
  await start();
  assert.ok(new URL(page.url()).hash === "#project=" + parent);
  assert.equal(new URL(page.url()).searchParams.get("view"), "workspace");
  await button("Activity",detail).waitFor();
  await button("Edit delivery", detail).click();
  await current.getByLabel("Contract version").fill("2");
  await button("Map fields", current).click();
  await button("Delivery policy", current).click();
  await current.getByLabel("Retries", {exact:true}).fill("1");
  await button("Review integration", current).click();
  await button("Save integration", current).click();
  await detail.waitFor({state:"detached"});
  await button("Review architecture").click();
  await button("Save architecture", current).waitFor();
  assert.deepEqual(source(file), link, "Review must not alter the previous contract.");
  let writes=0, written=false;
  if (runtime==="node") {
    // Lose only the response. The real host must have saved both contracts.
    await page.route(origin+"/apply", async route=>{
      writes++;
      const saved = await route.fetch({ timeout:60000 });
      written = saved.status()===200;
      await route.abort("failed");
    });
  }
  await button("Save architecture", current).click();
  if (runtime==="node") {
    await button("Check status",current).waitFor({timeout:60000});
    assert.ok(written);
    assert.equal(await button("Save architecture").count(),0);
    await cap("unknown");
    await page.reload();
    await button("Check status",current).click();
  }
  await current.getByText("Workspace updated.", {exact:true}).waitFor({timeout:60000});
  await button("Done", current).click();
  if (runtime==="node") assert.equal(writes,1, "Receipt lookup must not resend the edit.");
  for (const name of [file,"services/orders/integrations/contracts.json","services/invoicing/integrations/contracts.json"])
    assert.deepEqual(source(name), {...link,version:2,retries:1});
});

test("the workflow preserves a paused binding and shows the first UTC delivery separately from retries", async t => {
  const {page, button, start, choose, current, detail, cap} = await launch(t, "go", async draft => {
    const { architectureFor } = await import("../../gui/web/project-model.mjs");
    draft.modules[1].behavior.transitions.open.push("released");
    const base = {...require("../fixtures/service-links.json").integrations[0], trigger:"changeStatus"};
    base.mappings = [base.mappings[0]];
    draft.architecture = architectureFor(draft);
    draft.architecture.integrations = [
      {...base, id:"any-status", deliverAt:"minute"},
      {...base, id:"final-status", enabled:false, transition:["open","released"], deliverAt:"09:30"},
    ];
  });
  await button("Edit transitions from open").click();
  const target = current.getByRole("checkbox",{name:"released",exact:true});
  await target.uncheck();
  await button("Save transitions",current).press("Enter");
  assert.match(await current.getByRole("alert").innerText(),/Delivery final-status uses open → released/);
  assert.equal(await target.isChecked(),false);
  await cap("blocked");
  await page.keyboard.press("Escape");
  await button("Discard edits",current).click();
  await start();
  assert.equal(await button("Edit for all transitions",detail).count(),1);
  assert.equal(await button("Edit delivery",detail).count(),0);
  await choose("Completed transition","open → released");
  assert.equal(await button("Edit delivery",detail).count(),1);
  assert.equal(await button("Edit for all transitions",detail).count(),1);
  const text = await detail.innerText();
  assert.match(text,/Disabled/);
  assert.match(text,/Next UTC minute/);
  assert.match(text,/Next 09:30 UTC/);
  assert.match(text,/2 retries/);
  if (!process.env.KIMEPOP_GUI_ENGINE || process.env.KIMEPOP_GUI_ENGINE==="chromium") {
    await page.emulateMedia({forcedColors:"active"});
    await page.setViewportSize({width:768,height:820});
    await button("Edit delivery",detail).focus();
    await cap("forced");
  }
});

test("a transition delivery never switches to a missing, ambiguous or conflicting module", async t => {
  const { page, button, detail, current, start, choose } = await launch(t, "node");
  await start();
  const route = new URL(page.url());
  await button("Add delivery",detail).click();
  await choose("Target service","invoicing");
  await page.keyboard.press("Escape");
  await button("Keep editing", current).click();
  assert.match(await current.innerText(),/invoicing/);
  await page.keyboard.press("Escape");
  await button("Discard changes",current).click();
  assert.equal(await detail.isVisible(),true);
  await page.keyboard.press("Escape");
  for (const change of [q=>q.delete("projectId"),q=>q.append("resource",q.get("resource")),
    q=>q.set("resource","missing"),q=>q.delete("node"),q=>q.set("deliveries","unknown"),
    q=>q.set("memberId","invalid"),q=>q.append("deliveries","transitions")]) {
    const invalid = new URL(route);
    change(invalid.searchParams);
    await page.goto(invalid.href);
    await page.getByText("Selection unavailable", {exact:true}).waitFor();
    assert.equal(await detail.count(),0);
    assert.equal(await button("Add delivery").count(),0);
  }
});

test("transition controls fit the workflow header and the picker returns focus on Escape", async t => {
  const { page, button, detail, cap } = await launch(t, "node");
  const control = button("Transition deliveries");
  for (const width of [1440,1040,768,320]) {
    await page.setViewportSize({width,height:760});
    await page.evaluate(n=>document.documentElement.style.fontSize=n===320?"200%":"",width);
    await control.scrollIntoViewIfNeeded();
    await cap("controls-"+width);
    const controls = await control.evaluate(n=>[...n.closest("header").querySelectorAll("button")].map(b=>{
      const rect=b.getBoundingClientRect();
      return { top:Math.round(rect.top), height:rect.height, fits:rect.left>=0 && rect.right<=innerWidth+1 &&
        [b, b.querySelector("span")].filter(Boolean).every(x=>x.scrollWidth <= x.clientWidth+1) };
    }));
    assert.ok(controls.length>=3);
    for (const c of controls) {
      assert.ok(c.fits, "Header at "+width+"px "+JSON.stringify(controls));
      assert.ok(controls.filter(x=>x.top===c.top).every(x=>x.height===c.height));
    }
  }
  await control.click();
  const trigger = detail.getByRole("button",{name:/^Completed transition ·/});
  await trigger.click();
  await page.getByRole("option",{name:"open → held",exact:true}).waitFor();
  await cap("picker-320");
  await page.keyboard.press("Escape");
  assert.ok(await trigger.evaluate(n=>n===document.activeElement));
  assert.equal(await button("Add delivery",detail).count(),0);
});

test("Back restores the workflow delivery trigger, source identity and keyboard focus", async t => {
  const {page, start, button, detail} = await launch(t, "go");
  const url = page.url();
  await start();
  await page.keyboard.press("Escape");
  await detail.waitFor({state:"detached"});
  await page.goBack();
  await page.getByRole("heading", { name: /Status transitions/ }).first().waitFor();
  assert.equal(page.url(),url);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.ok(await button("Transition deliveries").evaluate(el=>document.activeElement===el));
});
