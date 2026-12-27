const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");

async function fixture(t, theme = "light") {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const design = scenario();
  const server = await host({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 955 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, design);
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=architecture");
  const button = (name, where = page) =>
    where.getByRole("button", { name, exact: typeof name === "string" }).first();
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).architecture);
  const choose = async (name, value) => {
    await button(new RegExp("^" + name + " ·"), dialog).press("Enter");
    await page.getByRole("option", { name: value, exact: true }).press("Enter");
  };
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
  };
  const dialog = page.getByRole("dialog", { name: /^(Connect services|Edit dependency)$/ });
  const side = page.getByRole("complementary", { name: "Architecture inspector" });
  return { page, button, read, choose, shot, dialog, side, design };
}

test("version differences survive a reload and name the consumer without merging operations or enabling delivery", async (t) => {
  const { page, button, read, choose, shot, dialog, side, design } = await fixture(t, "dark");
  await button("Select alpha").press("Enter");
  await button("Connect services").press("Enter");
  await choose("Target", "beta");
  for (const [label, value] of [
    ["Contract or topic", "place"],
    ["Version", "2"],
    ["HTTP method", "POST"],
    ["Operation path", "/entries"],
  ])
    await dialog.getByLabel(label, { exact: true }).fill(value);
  await shot("versions");
  const summary = await dialog.innerText();
  assert.match(summary, /Version difference/);
  assert.match(summary, /alpha.*place.*v1/);
  assert.match(summary, /alpha → beta → charlie → alpha/);
  assert.doesNotMatch(summary, /reserve/);
  assert.match(summary, /project\.kimepop\.json/);
  await dialog.getByLabel("Version", { exact: true }).fill("1");
  assert.doesNotMatch(await dialog.innerText(), /Version difference/);
  await dialog.getByLabel("Version", { exact: true }).fill("2");
  await button("Save to draft", dialog).press("Enter");
  const next = await read();
  assert.equal(next.relations.length, 10);
  assert.deepEqual(next.integrations, []);
  assert.deepEqual(next.relations.slice(0, 9), design.architecture.relations);
  const entry = next.relations.at(-1);
  assert.equal(entry.version, "2");
  assert.equal(entry.proposal, true);
  await page.reload();
  await side.getByRole("heading", { name: "place", exact: true }).waitFor();
  assert.match(await side.innerText(), /Version difference/);
  assert.match(await side.innerText(), /alpha.*place.*v1/);
  await shot("reopened");
  await button("Edit dependency", side).click();
  await dialog.getByLabel("Contract or topic").fill("appointment");
  assert.doesNotMatch(await dialog.innerText(), /Version difference/);
  await button("Save to draft", dialog).click();
  await side.getByRole("heading", { name: "appointment", exact: true }).waitFor();
  assert.doesNotMatch(await side.innerText(), /Version difference/);
  assert.equal((await read()).relations.at(-1).id, entry.id);
  await button("Undo").click();
  assert.deepEqual(await read(), next);
});

test("invalid dependency edits retain the valid fields and clear the error when a picker corrects it", async (t) => {
  const { page, button, read, choose, shot, dialog, side, design } = await fixture(t);
  await button(/HTTP · place/, side).click();
  await button("Edit dependency", side).click();
  await dialog.getByLabel("Description").fill("Call when ready");
  await choose("Source", "beta");
  await button("Save to draft", dialog).click();
  const alert = dialog.locator('[role="alert"]');
  assert.match(await alert.textContent(), /different/);
  await shot("self");
  await choose("Source", "alpha");
  assert.equal(await alert.textContent(), "");
  assert.equal(await dialog.getByLabel("Description").inputValue(), "Call when ready");
  await dialog.getByLabel("Contract or topic").fill("reserve");
  await button("Save to draft", dialog).press("Enter");
  assert.match(await alert.textContent(), /already recorded/);
  await dialog.getByLabel("Contract or topic").fill("deliver");
  assert.equal(await alert.textContent(), "");
  assert.deepEqual(await read(), design.architecture);
  await page.keyboard.press("Escape");
  await button("Keep editing").press("Enter");
  assert.equal(await dialog.getByLabel("Description").inputValue(), "Call when ready");
  await button("Save to draft", dialog).press("Enter");
  const current = await read();
  assert.equal(current.relations[0].description, "Call when ready");
  assert.equal(current.relations[0].field, design.architecture.relations[0].field);
  assert.deepEqual(current.integrations, []);
});

test("dependency review remains reachable at narrow widths, 200% text and high contrast", async (t) => {
  const { page, button, choose, shot, dialog } = await fixture(t);
  await button("Select alpha").click();
  await button("Connect services").click();
  await choose("Target", "beta");
  await dialog.getByLabel("Contract or topic").fill("fulfilment");
  for (const [width, height, scale] of [
    [1807, 1315, 1],
    [1120, 780, 1],
    [768, 900, 1],
    [320, 740, 1],
    [320, 740, 2],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate((n) => {
      document.documentElement.style.fontSize = n * 100 + "%";
    }, scale);
    if (scale === 2) await page.emulateMedia({ forcedColors: "active" });
    await dialog.getByLabel("Description").fill("Checking " + width);
    await dialog.getByLabel("Description").scrollIntoViewIfNeeded();
    const fit = await dialog.evaluate((d) => {
      const field = d.querySelector("textarea");
      const save = d.querySelector("[type=submit]");
      const header = d.querySelector("header");
      const bounds = (el) => el.getBoundingClientRect();
      const buttons = Array.from(d.querySelectorAll("footer button"));
      const fields = Array.from(d.querySelectorAll(".control input,.control .picker")).filter(
        (x) => x.getClientRects().length,
      );
      return {
        overflow: [d, ...d.querySelectorAll("form,.body,footer,header,.control")].some(
          (el) => el.scrollWidth > el.clientWidth + 1,
        ),
        font: parseFloat(getComputedStyle(document.documentElement).fontSize),
        right: bounds(d).right,
        field:
          !!field &&
          bounds(field).top >= bounds(header).bottom - 1 &&
          bounds(field).bottom <= bounds(d.querySelector("footer")).top + 1,
        primary: bounds(save).bottom <= innerHeight && bounds(save).top > 0,
        heights: new Set(buttons.map((x) => bounds(x).height)).size,
        adjacent: fields.every((a) =>
          fields.every(
            (b) => Math.abs(bounds(a).bottom - bounds(b).bottom) > 1 || bounds(a).height === bounds(b).height,
          ),
        ),
      };
    });
    await shot("review-" + width + "-" + scale);
    assert.deepEqual(fit, {
      overflow: false,
      font: 16 * scale,
      right: width,
      field: true,
      primary: true,
      heights: 1,
      adjacent: true,
    });
  }
  await button("Save to draft", dialog).click();
  await dialog.waitFor({ state: "hidden" });
});

test("external providers stay explicit and inert through save, reload and impact inspection", async t => {
  const { page, button, read, choose, shot, dialog, side, design } = await fixture(t);
  await button("Select alpha").click();
  await button("Connect services").click();
  await choose("Target", "External provider");
  await choose("Relationship type", "External");
  const provider = dialog.getByLabel("External provider ID",{exact:true});
  await provider.fill("not a provider");
  await dialog.getByLabel("Contract or topic",{exact:true}).fill("publishReceipt");
  await dialog.getByLabel("Version",{exact:true}).fill("3");
  await button("Save to draft",dialog).click();
  assert.ok(await dialog.isVisible());
  assert.deepEqual((await read()).relations,design.architecture.relations);
  await provider.fill("dispatch");
  await button("Save to draft",dialog).press("Enter");
  await dialog.waitFor({state:"hidden"});
  const next = await read();
  const link = next.relations.at(-1);
  assert.equal(link.to,"external:dispatch");
  assert.equal(link.from,next.services[0].id);
  assert.equal(link.kind,"external");
  assert.equal(link.resource,"");
  assert.equal(link.field,"");
  assert.deepEqual(next.integrations,[]);
  await page.reload();
  await side.getByRole("heading",{name:"publishReceipt",exact:true}).waitFor();
  assert.deepEqual(await read(),next);
  await button("Select dispatch").waitFor();
  await shot("external-dispatch");
});

test("isolate and expand a service without hiding the wrong owner or changing contracts", async t => {
  const { page, button, read, shot, side } = await fixture(t);
  await button("Select beta").press("Enter");
  const original = await read();
  const view = async label => {
    await button(/^Explore ·/, side).press("Enter");
    await page.getByRole("option", { name: label, exact: true }).press("Enter");
  };
  const visible = page.locator(".arch-node:visible");
  // Selecting a card can replace the canvas. Wait for the selected owner
  // and a second rendered peer before measuring the unfiltered set.
  await button("Select beta", page.locator(".arch-node.current")).waitFor();
  await button("Select alpha", visible).waitFor();
  const before = await visible.count();
  assert.ok(before > 1);
  await view("Isolate");
  await button("Select alpha").waitFor({state:"hidden"});
  assert.equal(await visible.count(), 1);
  assert.equal(await button("Select beta", visible).count(), 1);
  await button("Expand beta").press("Enter");
  await button("Open module entry", visible).waitFor();
  await shot("isolate-beta");
  await view("All services");
  await button("Select alpha", visible).waitFor();
  assert.equal(await visible.count(), before);
  assert.deepEqual(await read(),original);
});

test("dependency warnings identify owners and contract gaps even with no executable links",async t=>{
  const {page,button,read,shot}=await fixture(t);
  const before=await read();
  await button("Integrations").press("Enter");
  const review=page.locator("dialog[open] .link-diagnostics").filter({has:page.locator(":scope > summary", {hasText:"Check dependencies"})});
  await page.getByText("Check dependencies",{exact:true}).press("Enter");
  await shot("contract-review");
  const body=await review.innerText();
  assert.equal(await review.getByRole("list",{name:"Permission not documented"}).getByRole("listitem").count(),4);
  assert.match(body,/Permission not documented · 4/);
  assert.match(body,/alpha → beta · place/);
  assert.match(body,/No matching delivery · 4/);
  assert.doesNotMatch(body,/alpha → .* · review\b/);
  for(const width of [768,320]){
    await page.setViewportSize({width,height:800});
    await page.evaluate(size=>document.documentElement.style.fontSize=size,width===320?"200%":"100%");
    assert.ok(await review.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot("contract-review-"+width);
  }
  await page.keyboard.press("Escape");
  await review.waitFor({state:"hidden"});
  assert.deepEqual(await read(),before);
});

test("documented safeguards survive reopening and flag risks without enabling a call",async t=>{
 const {page,dialog,choose,button,side,read,shot}=await fixture(t,"dark");
 await button(/HTTP · place/,side).click();
 await button("Edit dependency",side).click();
 await choose("Authentication","None");
 await choose("On failure","No handler");
 await choose("Data access","Direct database access");
 await shot("safeguards");
 await button("Save to draft",dialog).click();
 await page.reload();
 const saved=await read();
 assert.deepEqual(saved.relations[0].safeguards,{authentication:"none",failure:"none",access:"database"});
 assert.deepEqual(saved.integrations,[]);
 await button("Integrations").click();
 const review=page.getByRole("dialog",{name:"Integrations",exact:true});
 await review.locator("summary").filter({hasText:"Check dependencies"}).click();
 for(const name of ["No authentication","No failure handler","Direct database access","Unprotected endpoints"]){
   assert.match(await review.getByRole("list",{name,exact:true}).innerText(),/alpha → beta · place/);
 }
 await shot("findings");
 await page.keyboard.press("Escape");
 await button("Edit dependency",side).click();
 await choose("Authentication","Mutual TLS");
 await choose("Data access","Access denied");
 await choose("On failure","Reject request");
 await button("Save to draft",dialog).press("Enter");
 assert.deepEqual((await read()).relations[0].safeguards,{authentication:"mtls",failure:"reject",access:"denied"});
 await button("Integrations").click();
 await review.locator("summary").filter({hasText:"Check dependencies"}).click();
 assert.match(await review.getByRole("list",{name:"Access denied by policy"}).innerText(),/alpha → beta · place/);
 assert.equal(await review.getByRole("list",{name:"No authentication",exact:true}).count(),0);
});
