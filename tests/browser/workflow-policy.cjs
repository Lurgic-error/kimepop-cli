const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");

test("workflow transitions and grouped business rules survive navigation, testing and reload", async (t) => {
  const gui = await require("../../gui/server")({ port: "0", chooseFolder: null });
  t.after(() => gui.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const requests = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") requests.push(r.method());
  });
  page.setDefaultTimeout(5000);
  const route = (view) =>
    page.goto("http://127.0.0.1:" + gui.address().port + "/?module=product&view=" + view);
  const btn = (name, root = page) => root.getByRole("button", { name, exact: true });
  const dialog = page.locator("dialog[open]").last();
  const choose = async (name, value) => {
    await dialog.getByRole("button", { name: new RegExp("^" + name + " · ") }).click();
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  const draft = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.workflowPolicy,
    );
  async function view(name, root = dialog) {
    for (const [width, scale, scheme, forced] of [
      [1440, 100, "light", "none"],
      [768, 100, "dark", "none"],
      [320, 200, "dark", "none"],
      [768, 100, "light", "active"],
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce", forcedColors: forced });
      await page.evaluate((s) => (document.documentElement.style.fontSize = s + "%"), scale);
      await page.waitForTimeout(120);
      const extra = await root.evaluate((el) =>
        Math.max(
          document.documentElement.scrollWidth - innerWidth,
          el.scrollWidth - el.clientWidth,
          ...[...el.querySelectorAll(".body, .wf-layout, .wf-block, .wf-controls, button")]
            .filter((x) => x.clientWidth > 0)
            .map((x) => x.scrollWidth - x.clientWidth),
        ),
      );
      assert.ok(extra <= 2, name + " must fit at " + width + "px, overflow " + extra);
      if (name === "decision-table") {
        const clipped = await dialog
          .locator(".wf-cases tbody td")
          .evaluateAll((cells) => cells.filter((c) => c.scrollHeight > c.clientHeight + 2).length);
        assert.equal(clipped, 0, "Each decision cell must contain its label and control at " + width + "px");
        if (width === 320) await dialog.getByLabel("Case 2 · stock").scrollIntoViewIfNeeded();
        else {
          const heights = await dialog
            .locator(".wf-cases tbody tr")
            .first()
            .locator("input,button")
            .evaluateAll((nodes) => nodes.map((node) => node.offsetHeight));
          assert.equal(
            new Set(heights).size,
            1,
            "Decision controls should align at " + width + "px " + heights.join(", "),
          );
        }
      }
      if (name === "reviewer-simulation" && width === 320)
        await btn("Reset sample votes", dialog).scrollIntoViewIfNeeded();
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(
            process.env.KP_EVIDENCE,
            name + "-" + width + "-" + (forced === "active" ? "forced" : scheme) + ".png",
          ),
        });
    }
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
    await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
  }
  await route("rules");
  await btn("Add rule").click();
  await dialog.getByLabel("Rule ID").fill("inStock");
  await choose("Field 1", "stock · integer");
  await choose("Comparison 1", "Greater than");
  await dialog.getByLabel("Value 1", { exact: true }).fill("0");
  await btn("Add condition", dialog).click();
  await choose("Field 2", "name · string");
  await choose("Comparison 2", "Is present");
  await view("rule-form");
  await page.keyboard.press("Escape");
  await btn("Keep editing").click();
  assert.equal(await dialog.getByLabel("Rule ID").inputValue(), "inStock");
  await btn("Review rule", dialog).click();
  await btn("Save rule", dialog).click();
  await btn("Test rule inStock").waitFor();
  assert.equal((await draft()).rules[0].condition.all.length, 2);
  await btn("Test rule inStock").click();
  await dialog.getByLabel("Sample name").fill("test");
  await dialog.getByLabel("Sample stock").fill("0");
  await btn("Run simulation", dialog).click();
  await dialog.getByRole("status").filter({ hasText: "did not pass" }).waitFor();
  await dialog.getByLabel("Sample stock").fill("2");
  await btn("Run simulation", dialog).click();
  await dialog.getByRole("status").filter({ hasText: "passed" }).waitFor();
  await view("rule-simulation");
  await page.keyboard.press("Escape");
  await btn("Add decision table").click();
  await dialog.getByLabel("Rule ID").fill("allowedStock");
  await choose("First field", "stock · integer");
  await choose("Second field", "sku · string");
  await dialog.getByLabel("Case 1 · stock").fill("0");
  await dialog.getByLabel("Case 1 · sku").fill("test");
  await btn("Add case", dialog).click();
  await dialog.getByLabel("Case 2 · stock").fill("00");
  await dialog.getByLabel("Case 2 · sku").fill("test");
  await btn("Review decision table", dialog).click();
  await dialog.getByRole("alert").filter({ hasText: "Cases 1 and 2" }).waitFor();
  await dialog.getByLabel("Case 2 · stock").fill("2");
  await choose("Case 1 stock comparison", "At most");
  await choose("Case 2 stock comparison", "At least");
  await dialog.getByLabel("Case 2 · stock").fill("0");
  await btn("Review decision table", dialog).click();
  await dialog.getByRole("alert").filter({ hasText: "overlap" }).waitFor();
  await dialog.getByLabel("Case 2 · stock").fill("2");
  await view("decision-table");
  await btn("Review decision table", dialog).click();
  await btn("Save decision table", dialog).click();
  await btn("Edit rule allowedStock").waitFor();
  await page.reload();
  await btn("Edit rule allowedStock").click();
  assert.equal(await dialog.getByLabel("Case 2 · stock").inputValue(), "2");
  assert.equal((await draft()).rules.find((r) => r.id === "allowedStock").condition.any[1].all[0].op, "gte");
  await btn("Remove case 2", dialog).click();
  await btn("Undo removal", dialog).click();
  assert.equal(await dialog.getByLabel("Case 2 · sku").inputValue(), "test");
  await page.keyboard.press("Escape");
  await btn("Discard edits").click();
  await btn("Edit conditions allowedStock").click();
  await btn("Review rule", dialog).waitFor();
  await btn("Cancel", dialog).click();
  await btn("Test rule allowedStock").click();
  await dialog.getByLabel("Sample stock").fill("2");
  await dialog.getByLabel("Sample sku").fill("test");
  await btn("Run simulation", dialog).click();
  await dialog.getByRole("status").filter({ hasText: "passed" }).waitFor();
  await dialog.getByLabel("Sample sku").fill("unlisted");
  await btn("Run simulation", dialog).click();
  await dialog.getByRole("status").filter({ hasText: "did not pass" }).waitFor();
  await page.keyboard.press("Escape");
  await route("workflow");
  await btn("Connect from draft").press("Enter");
  await choose("Business rule", "inStock");
  await dialog.getByLabel("Required permission").fill("product:review");
  await dialog.getByRole("checkbox", { name: "Require an independent reviewer" }).check({ force: true });
  await view("transition-inspector");
  await btn("Review transition", dialog).click();
  await btn("Apply transition", dialog).click();
  await btn("Edit guard from draft to active").waitFor();
  assert.equal((await draft()).guards[0].rule, "inStock");
  await page.reload();
  await btn("Edit guard from draft to active").waitFor();
  await view("workflow", page.locator(".domain-workbench"));
  await btn("Connect from active").dragTo(btn("Connect from draft"));
  await dialog.getByRole("button", { name: "Source · active", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Destination · draft", exact: true }).waitFor();
  await btn("Cancel", dialog).click();
  await btn("Simulate draft to active").click();
  await dialog.getByLabel("Sample stock").fill("1");
  await dialog.getByLabel("Sample name").fill("test");
  await btn("Run simulation", dialog).click();
  await dialog.getByRole("status").filter({ hasText: "passed" }).waitFor();
  await dialog.getByLabel("Actor is the creator").check({ force: true });
  await btn("Run simulation", dialog).click();
  await dialog
    .getByRole("status")
    .filter({ hasText: /independent human/i })
    .waitFor();
  await page.keyboard.press("Escape");
  await btn("Edit guard from draft to active").click();
  await dialog.locator("summary").filter({ hasText: "Reviewers and approvals" }).click();
  await btn("Add reviewer group", dialog).click();
  await dialog.getByLabel("Reviewer permission 1").fill("review:inventory");
  await dialog.getByLabel("Approvals needed 1").fill("2");
  await btn("Review transition", dialog).click();
  await btn("Apply transition", dialog).click();
  const configured = await draft();
  await btn("Simulate draft to active").click();
  await dialog.getByLabel("Sample stock").fill("1");
  await dialog.getByLabel("Sample name").fill("test");
  const simulate = async (outcome) => {
    await btn("Run simulation", dialog).click();
    await dialog.getByRole("status").filter({ hasText: outcome }).waitFor();
  };
  await simulate("1 more required");
  await simulate("Already reviewed");
  await btn("Next reviewer", dialog).click();
  await view("reviewer-simulation");
  await simulate("passed");
  await btn("Reset sample votes", dialog).click();
  await simulate("1 more required");
  await dialog.getByLabel("Sample stock").fill("2");
  await simulate("1 more required");
  await dialog.locator("summary").filter({ hasText: "Simulation clock" }).click();
  await dialog.getByLabel("Decision time · UTC").fill("2026-02-30T00:00:00Z");
  await simulate("Use a valid UTC");
  await page.keyboard.press("Escape");
  assert.deepEqual(await draft(), configured);
  await btn("Edit guard from draft to active").click();
  const assignment = dialog.getByLabel("Require an assigned reviewer");
  assert.equal(await assignment.count(), 1, "Sequential groups support optional assignment");
  assert.ok(!(await assignment.isChecked()));
  await assignment.press("Space");
  assert.ok(await assignment.isChecked());
  assert.match(await dialog.innerText(), /account policy.*live/i);
  const minutes = dialog.getByLabel("Assignment window in minutes");
  await minutes.fill("1441");
  await btn("Review transition", dialog).click();
  await dialog.getByText(/Reviewer claims need/).waitFor();
  assert.deepEqual(await draft(), configured);
  await minutes.fill("30");
  await view("claim-setup");
  await btn("Review transition", dialog).click();
  await dialog.getByText(/Assignment.*30 min/).waitFor();
  await btn("Apply transition", dialog).click();
  await page.reload();
  await btn("Simulate draft to active").click();
  assert.equal((await draft()).guards[0].claimMinutes, 30);
  await dialog.getByLabel("Sample stock").fill("1");
  await dialog.getByLabel("Sample name").fill("test");
  await dialog.getByLabel("Sample case reference").fill("Review.37");
  await simulate("No vote recorded");
  await choose("Routing step", "Assign reviewer");
  await simulate("No vote recorded");
  await choose("Routing step", "Record vote");
  await simulate("1 more required");
  await btn("Next reviewer", dialog).click();
  await choose("Routing step", "Record vote");
  await simulate(/active assignment/);
  await btn("Reset sample votes", dialog).click();
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
});

test("the policy editor recovers a failed module load in place without losing the saved rules", async t => {
  const gui=await require("../../gui/server")({port:"0",chooseFolder:null});
  t.after(()=>gui.close());
  const browser=await browserType.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:840},reducedMotion:"reduce"});
  page.setDefaultTimeout(10000);
  const button=name=>page.getByRole("button",{name,exact:true});
  const url="http://127.0.0.1:"+gui.address().port+"/?module=product&view=rules";
  await page.goto(url);
  await button("Add rule").waitFor();
  const saved=()=>page.evaluate(()=>localStorage.getItem("kimepop.design.1"));
  const prior=await saved();
  assert.ok(prior);
  let attempts=0;
  await page.route(/\/workflow-editor\.js(?:\?.*)?$/,route=>++attempts<3?route.fulfill({status:503,body:"temporarily unavailable"}):route.continue());
  await page.reload();
  await page.evaluate(()=>document.documentElement.style.fontSize="200%");
  const retry=button("Retry loading rules");
  await retry.waitFor();
  await retry.press("Enter");
  await page.getByRole("alert").filter({hasText:/still unavailable/i}).waitFor();
  assert.ok(await retry.evaluate(el=>el===document.activeElement));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await retry.click();
  await button("Add rule").waitFor();
  assert.equal(page.url(),url);
  assert.equal(await saved(),prior);
  assert.equal(attempts,3);
  assert.equal(await retry.count(),0);
});

test("the rule editor previews a previous value and a trusted actor without persisting simulation inputs", async t=>{
 const gui=await require("../../gui/server")({port:"0",chooseFolder:null});
 t.after(()=>gui.close());
 const browser=await browserType.launch();
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1120,height:800}});
 page.setDefaultTimeout(10000);
 const b=name=>page.getByRole("button",{name,exact:true});
 await page.goto("http://127.0.0.1:"+gui.address().port+"/?module=product&view=rules");
 await b("Add rule").click();
 const dialog=page.locator("dialog[open]").last();
 const pick=async(label,value)=>{
  await dialog.getByRole("button",{name:new RegExp("^"+label+" ·")}).press("Enter");
  await page.getByRole("option",{name:value,exact:true}).press("Enter");
 };
 await dialog.getByLabel("Rule ID").fill("reduction");
 await pick("Field 1","Input stock · integer");
 await pick("Comparison 1","Less than");
 await pick("Compare with 1","Previous stock · integer");
 await b("Add condition").click();
 await pick("Field 2","Actor type · string");
 await pick("Comparison 2","Is one of");
 await dialog.getByLabel("Value 2",{exact:true}).fill("human");
 await dialog.getByLabel("Value 3",{exact:true}).fill("reviewer");
 await b("Review rule").click();
 await b("Save rule").click();
 await b("Test rule reduction").waitFor();
 await page.reload();
 await b("Test rule reduction").press("Enter");
 await dialog.getByLabel("Sample Input stock").fill("13607");
 await dialog.getByLabel("Sample Previous stock").fill("13608");
 const actor=dialog.getByLabel("Sample Actor type");
 for(const [type,expected] of [["service","did not pass"],["human","passed"]]){
  await actor.fill(type);
  await b("Run simulation").click();
  await dialog.getByRole("status").filter({hasText:expected}).waitFor();
 }
 await b("Close simulation").click();
 const design=await page.evaluate(()=>localStorage.getItem("kimepop.design.1"));
 assert.doesNotMatch(design,/13607|13608/);
 const conditions=JSON.parse(design).modules[0].behavior.workflowPolicy.rules[0].condition.all;
 assert.equal(conditions[0].compareField,"@previous.stock");
 assert.deepEqual(conditions[1].any.map(c=>[c.field,c.op,c.value]),[
  ["@actor.principalType","eq","human"],["@actor.principalType","eq","reviewer"]
 ]);
});

test("a related status rule saves only the local binding and tests both outcomes",async t=>{
  const gui=await require("../../gui/server")({port:"0",chooseFolder:null});
  t.after(()=>gui.close());
  const browser=await browserType.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:768,height:900}});
  page.setDefaultTimeout(12000);
  const {starter,field}=await import("../../gui/web/design.mjs");
  const design=starter();
  design.modules[1].statuses=["open","closed"];
  design.modules[0].fields.push({...field("category","ref"),arg:"category"});
  await page.addInitScript(d=>{
    if(!localStorage.getItem("kimepop.design.1"))localStorage.setItem("kimepop.design.1",JSON.stringify(d));
  },design);
  await page.goto("http://127.0.0.1:"+gui.address().port+"/?module=product&view=rules");
  const b=name=>page.getByRole("button",{name,exact:true});
  const dialog=page.locator("dialog[open]").last();
  await b("Add rule").click();
  await dialog.getByLabel("Rule ID").fill("categoryOpen");
  await dialog.getByRole("button",{name:/^Field 1 ·/}).press("Enter");
  await page.getByRole("option",{name:"Related category status · string",exact:true}).press("Enter");
  await dialog.getByLabel("Value 1",{exact:true}).fill("open");
  await b("Review rule").click();
  await b("Save rule").click();
  await b("Test rule categoryOpen").waitFor();
  await page.reload();
  await b("Test rule categoryOpen").press("Enter");
  for(const [status,expected] of [["sampleClosed","did not pass"],["open","passed"]]){
    await dialog.getByLabel("Sample Related category status").fill(status);
    await b("Run simulation").click();
    await dialog.getByRole("status").filter({hasText:expected}).waitFor();
  }
  await b("Close simulation").click();
  const saved=await page.evaluate(()=>localStorage.getItem("kimepop.design.1"));
  assert.match(saved,/@related\.category\.status/);
  assert.doesNotMatch(saved,/sampleClosed/);
});

test("simulation distinguishes omitted, explicit null and literal text and names rule dependencies",async t=>{
  const gui=await require("../../gui/server")({port:"0",chooseFolder:null});
  t.after(()=>gui.close());
  const browser=await browserType.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:740}});
  page.setDefaultTimeout(7000);
  const design=(await import("../../gui/web/design.mjs")).starter();
  design.modules[0].behavior={workflowPolicy:{version:3,rules:[{id:"redacted",onWrite:true,condition:{field:"description",op:"null"}}]}};
  await page.addInitScript(d=>localStorage.setItem("kimepop.design.1",JSON.stringify(d)),design);
  await page.goto("http://127.0.0.1:"+gui.address().port+"/?module=product&view=rules");
  await page.evaluate(()=>document.documentElement.style.fontSize="200%");
  const b=name=>page.getByRole("button",{name,exact:true});
  await b("Test rule redacted").press("Enter");
  const dialog=page.getByRole("dialog",{name:"Test rule"});
  await dialog.getByText("Policy v3 · Every write",{exact:true}).waitFor();
  await dialog.getByText("description · text",{exact:true}).waitFor();
  const value=dialog.getByLabel("Sample description",{exact:true});
  const nil=dialog.getByRole("checkbox",{name:"Use null for description",exact:true});
  const check=async expected=>{
    await b("Run simulation").press("Enter");
    await dialog.getByRole("status").filter({hasText:expected}).waitFor();
    assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  };
  await check("did not pass");
  await value.fill("null");
  await check("did not pass");
  await nil.press("Space");
  assert.equal(await value.isDisabled(),true);
  await check("passed");
  await nil.press("Space");
  assert.equal(await value.inputValue(),"null");
  await check("did not pass");
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  assert.ok(await b("Test rule redacted").evaluate(b=>b===document.activeElement));
});

test("declared final statuses flag outgoing paths and preserve a correction loop on save",async t=>{
  const gui=await require("../../gui/server")({port:"0",chooseFolder:null});
  t.after(()=>gui.close());
  const browser=await browserType.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1120,height:780}});
  page.setDefaultTimeout(8000);
  const design=await require("../fixtures/workflow-service.cjs").sample("go");
  await page.addInitScript(d=>{
    if(!localStorage.getItem("kimepop.design.1"))localStorage.setItem("kimepop.design.1",JSON.stringify(d));
  },design);
  await page.goto("http://127.0.0.1:"+gui.address().port+"/?module=claim&view=workflow");
  const b=name=>page.getByRole("button",{name,exact:true});
  const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.workflowPolicy);
  await b("Policy v1").press("Enter");
  const dialog=page.getByRole("dialog",{name:"Workflow policy"});
  const choice=s=>dialog.getByRole("checkbox",{name:"Final status "+s,exact:true});
  await dialog.getByText("Final statuses",{exact:true}).click();
  await choice("returned").press("Space");
  await b("Review policy").click();
  await dialog.getByText(/final status returned has an outgoing transition/i).waitFor();
  assert.equal((await saved()).finalStatuses,undefined);
  await choice("returned").press("Space");
  await choice("approved").press("Space");
  await b("Review policy").press("Enter");
  await page.locator("dialog[open]").last().getByText(/Final statuses · approved/).waitFor();
  await b("Save policy").click();
  await dialog.waitFor({state:"hidden"});
  assert.deepEqual((await saved()).finalStatuses,["approved"]);
  await page.reload();
  await page.getByText("Final statuses · approved",{exact:false}).first().waitFor();
});
