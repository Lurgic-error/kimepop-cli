// Run with Playwright and its Chromium browser installed. Use an isolated host
// and a new browser context so this test never edits a developer's draft.
const { browserType } = require("./fixture-engine.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const gui = require("../../gui/server");

test("every runtime type is selectable with the right controls", async t => {
  const { starter, available, managed, scalarOnly } = await import("../../gui/web/design.mjs");
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=fields");
  const row = page.locator("tbody tr").first();
  for (const runtime of ["go", "node"]) {
    if (runtime === "node") await page.getByRole("button", { name: "Node.js", exact: true }).click();
    for (const type of available({ ...starter(), runtime }, 0)) {
      await row.locator(".picker").first().click();
      await page.getByLabel("Search Type 1").fill(type);
      const choice = page.getByRole("option", {name:type, exact:true});
      assert.ok(await choice.locator(".symbol").isVisible(), "missing option icon for " + type);
      if (type === "boolean") {
        assert.equal(await choice.locator(".symbol svg[aria-hidden=true] path").count(), 1);
      }
      await choice.click();
      assert.ok(await row.locator(".picker .symbol").first().isVisible(), "missing selected icon for " + type);
      assert.ok((await row.locator(".picker").first().innerText()).includes(type));
      assert.equal(await page.getByLabel("array 1", { exact: true }).isDisabled(), scalarOnly.includes(type), type);
      assert.equal(await page.getByLabel("required 1", { exact: true }).isDisabled(), managed.includes(type), type);
      if (type === "polymorphicRef") {
        for (const name of ["category", "supplier"]) await row.getByLabel(name).check({ force: true });
        assert.match(await page.locator("#preview").innerText(), /polymorphicRef\(category,supplier\)/);
      }
    }
  }
  assert.deepEqual(errors, []);
});

test("type search works by meaning, preserves focus and updates the Node draft", async t => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=fields");
  await page.getByRole("button", { name: "Node.js", exact: true }).click();
  const price = page.getByLabel("Type 3 · number", {exact:true});
  await price.click();
  const search = page.getByLabel("Search Type 3");
  await search.fill("zzz");
  assert.ok(await page.getByText("No matches").isVisible());
  await search.fill("amount");
  assert.ok(await page.getByRole("option", {name:"money",exact:true}).isVisible());
  await search.press("ArrowDown");
  await page.keyboard.press("Escape");
  assert.ok(await price.evaluate(el => el === document.activeElement));
  await price.press("ArrowDown");
  await search.fill("money");
  await search.press("Enter");
  const scale = page.locator(".precision input").last();
  await scale.fill("19");
  await page.getByRole("button", {name:"Generate project"}).click();
  assert.ok(await scale.evaluate(el => el === document.activeElement && el.ariaInvalid === "true"));
  assert.equal(await page.locator("#notice").innerText(),"");
  await scale.fill("2");
  assert.equal(await page.locator("[aria-invalid]").count(),0);
  await page.locator(".precision input").first().fill("30");
  await page.getByLabel("array 3", {exact:true}).check({ force:true });
  for (const name of ["Go","Node.js"]) {
    await page.getByRole("button",{name,exact:true}).click();
    assert.match(await page.locator("#preview").innerText(), /price:money\(30,2\)\[\]!/);
  }
});

test("Node design survives import, constrained layout and real ZIP generation", async t => {
  const { starter, field, types, exact } = await import("../../gui/web/design.mjs");
  const design = starter();
  design.runtime = "node";
  const args = {enum:"new,used", ref:"category", polymorphicRef:"category,supplier"};
  design.modules[0].fields = types.map((type,i) => ({
    ...field("value" + i,type), arg: exact.includes(type) ? "30,2" : args[type] || "",
    ...(type === "object" && {array:true,properties:[{...field("amount","money"),arg:"30,2"}]})
  }));
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=fields");
  // The static input exists before the asynchronous shell has attached its
  // file handler. Wait for the same command that opens it for a developer.
  await page.getByRole("button", { name: "Open design", exact: true }).waitFor();
  await page.locator("#upload").setInputFiles({name:"inventory.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(design))});
  await page.locator("dialog").getByRole("button",{name:"Open design",exact:true}).click();
  await page.reload();
  for (const [width,height,scale] of [[1440,920,1],[860,800,1],[320,640,2]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(scale => document.documentElement.style.fontSize = (scale*100)+"%", scale);
    const picker = page.getByLabel(/^Type \d+ · money$/);
    await picker.evaluate(el => el.scrollIntoView({block:"center"}));
    await picker.click();
    await page.getByRole("listbox").waitFor();
    assert.equal(await page.getByRole("option").count(), 42);
    const bounds = await page.locator(".options").boundingBox();
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "overflow at " + width);
    await page.keyboard.press("Escape");
  }
  async function download(name) {
    const next = page.waitForEvent("download",{timeout:15000});
    await page.getByRole("button",{name,exact:true}).click();
    return require("node:fs").readFileSync(await (await next).path());
  }
  assert.deepEqual(JSON.parse(await download("Save design")).modules[0].fields, design.modules[0].fields);
  const zip = require("fflate").unzipSync(await download("Generate project"));
  const spec = Buffer.from(zip["inventory-api/src/modules/product/product.spec.js"]).toString();
  const fields = JSON.parse(spec.split("module.exports = ")[1].trim().replace(/;$/,"")).fields;
  assert.deepEqual(Object.values(fields).map(f => f.type), types);
  assert.equal(fields["value"+types.indexOf("object")].properties.amount.precision,30);
  assert.ok(zip["inventory-api/src/core/db/fieldPersistence.js"]);
});

test("existing Node editor preserves a failed review and reopens after a lost apply response", async t => {
  const fs = require("node:fs");
  const path = require("node:path");
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(),"kp-editor-"));
  t.after(() => fs.rmSync(tmp,{recursive:true,force:true}));
  const root = path.join(tmp,"inventory");
  const run = (cwd,...args) => require("node:child_process").execFileSync(process.execPath,
    [require.resolve("../../bin/cli"),...args],{cwd});
  run(tmp,"new","inventory");
  run(root,"m","product","-f","name:string!,price:number");
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:920}});
  page.on("dialog", dialog => dialog.accept());
  const click = name => page.getByRole("button",{name,exact:true}).click();
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=fields");
  await click("Open project");
  await click("Choose folder…");
  await page.getByRole("button",{name:"Review changes"}).waitFor();
  await click("Type 2 · number");
  await page.getByRole("option",{name:"money",exact:true}).click();
  await page.locator(".precision input").first().fill("30");
  await page.route("**/review", route => route.fulfill({status:409,body:"Review unavailable"}),{times:1});
  await click("Review changes");
  await page.getByText("Review unavailable").waitFor();
  await click("Close");
  assert.equal(await page.locator(".precision input").first().inputValue(),"30");
  const spec = path.join(root,"src/modules/product/product.spec.js");
  assert.match(fs.readFileSync(spec,"utf8"), /"number"/);
  await click("Review changes");
  let applies = 0;
  await page.route("**/apply", async route => {
    applies++;
    const result = await route.fetch();
    assert.equal(result.status(),200);
    await route.abort("failed");
  });
  await click("Apply changes");
  await page.getByText(/Outcome unknown/).waitFor({timeout:4000});
  await page.getByRole("button",{name:"Check status",exact:true}).waitFor();
  await page.reload();
  await page.getByText(/Backups of changed and removed files/).waitFor({timeout:5000});
  await click("Done");
  await page.getByLabel("Type 2 · money",{exact:true}).waitFor();
  assert.equal(await page.locator(".precision input").first().inputValue(),"30");
  assert.equal(applies,1);
  assert.match(fs.readFileSync(spec,"utf8"), /"money"/);
});

test("numbering settings preserve the draft and round-trip through a Node ZIP", async t => {
  const server = await gui({port:"0",chooseFolder:null});
  t.after(()=>server.close());
  const browser = await browserType.launch();
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:920}});
  page.setDefaultTimeout(5000);
  const click = name => page.getByRole("button",{name,exact:true}).click();
  await page.goto("http://127.0.0.1:"+server.address().port+"/?view=fields");
  await click("Node.js");
  await click("Add status");
  await page.getByLabel("Status name").fill("cancelled");
  await page.locator("dialog").getByRole("button",{name:"Add status"}).click();
  await click("Type 2 · string");
  await page.getByRole("option",{name:"sequence",exact:true}).click();
  const settings = page.getByRole("button",{name:"Numbering for sku"});
  assert.ok(await settings.isVisible());
  await settings.click();
  await page.getByLabel("Gapless numbering").check({force:true});
  await click("Issue number · On creation");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await click("Void number · Never");
  await page.getByRole("option",{name:"cancelled",exact:true}).click();
  await click("Apply numbering");
  assert.ok(await page.getByRole("button",{name:"Numbering for sku"}).evaluate(el=>document.activeElement===el));
  for (const name of ["Go","Node.js"]) {
    await click(name);
    assert.match(await page.locator("#preview").innerText(), /sku:sequence\(gapless,reserveUntil:active,voidOn:cancelled\)/);
  }
  await page.reload();
  for (const [width,height,zoom] of [[1440,920,1],[860,800,1],[320,640,2]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(z=>document.documentElement.style.fontSize=z*100+"%",zoom);
    await settings.click();
    const dialog = page.locator("dialog");
    assert.equal(await dialog.locator(".number-field").innerText(), "product / sku");
    assert.ok(await page.getByLabel("Gapless numbering").isChecked());
    assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    await click("Issue number · active");
    await page.keyboard.press("Escape");
    assert.ok(await dialog.isVisible());
    await page.getByLabel("Gapless numbering").uncheck({force:true});
    await click("Cancel");
    await page.getByText("Unsaved changes to product / sku will be lost.",{exact:true}).waitFor();
    await click("Discard changes");
    assert.match(await page.locator("#preview").innerText(),/sequence\(gapless/);
  }
  const download = page.waitForEvent("download",{timeout:20000});
  await click("Generate project");
  const files = require("fflate").unzipSync(require("node:fs").readFileSync(await (await download).path()));
  const spec = Buffer.from(files["inventory-api/src/modules/product/product.spec.js"]).toString();
  const field = JSON.parse(spec.split("module.exports = ")[1].trim().replace(/;$/,"")).fields.sku;
  assert.deepEqual(field.numbering,{format:"{number}",start:1,gapless:true,reserveUntil:"active",voidOn:"cancelled"});
});

test("runtime switch supports arrows and keeps its geometry and draft", async t => {
  const server = await gui({port:"0",chooseFolder:null});
  t.after(()=>server.close());
  const browser = await browserType.launch();
  t.after(()=>browser.close());
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:"+server.address().port+"/?view=fields");
  const check = async parent => {
    const group = page.locator(parent+" .switch");
    const go = group.getByRole("button",{name:"Go",exact:true});
    const node = group.getByRole("button",{name:"Node.js",exact:true});
    const before = await group.boundingBox();
    await go.press("ArrowRight");
    assert.equal(await node.getAttribute("aria-pressed"),"true");
    assert.ok(await node.evaluate(el=>document.activeElement===el));
    assert.equal((await group.boundingBox()).height,before.height);
    assert.ok(Math.abs((await go.boundingBox()).width-(await node.boundingBox()).width)<1);
    await node.press("ArrowLeft");
    assert.equal(await go.getAttribute("aria-pressed"),"true");
  };
  await page.getByLabel("Field name 1",{exact:true}).fill("codeName");
  await check("#heading");
  await page.locator("#heading .summary").click();
  await check(".project-form");
  await page.keyboard.press("Escape");
  assert.equal(await page.getByLabel("Field name 1",{exact:true}).inputValue(),"codeName");
});
