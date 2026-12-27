const { chromium } = require("playwright");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { fixture } = require("../fixtures/database-review.cjs");
const gui = require("../../gui/server");

test("index draft shows ordered SQL, invalidates stale previews and identifies overlapping keys", {
  skip: !process.env.KIMEPOP_GO,
}, async (t) => {
  const {root} = fixture(t);
  process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root),"private");
  const server = await gui({port:"0",chooseFolder:async () => root});
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(16000);
  const origin = "http://127.0.0.1:" + server.address().port;
  const url = origin + "/?view=indexes&module=product";
  await page.goto(url);
  const button = (name) => page.getByRole("button",{name,exact:true}).first();
  const click = (name) => button(name).click();
  const dialog = page.locator("dialog.domain-form[open]").first();
  const sql = dialog.locator("pre");
  const errors = [], routes = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (req) => { if (req.method() === "POST") routes.push(new URL(req.url()).pathname); });
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE) await page.screenshot({path:path.join(process.env.KP_EVIDENCE,"index-"+name+".png")});
  };
  for (const [runtime,database,width] of [["go","postgres",1440],["node","postgres",768],["node","mysql",320]]) {
    const design = (await import("../../gui/web/design.mjs")).starter();
    Object.assign(design,{runtime,database:"postgres",nodeDatabase:runtime==="node"?database:"mongodb"});
    design.modules[0].behavior = {indexes:[{fields:{name:1,sku:1}}]};
    await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)),design);
    await page.setViewportSize({width,height:860});
    await page.emulateMedia({colorScheme:width===768?"dark":"light",reducedMotion:"reduce"});
    await page.reload();
    if (width===320) await page.evaluate(()=>document.documentElement.style.fontSize="200%");
    await click("Add index");
    await dialog.getByText(/same leading column/).waitFor();
    await click("Add column");
    assert.match(await dialog.innerText(),/already exists/);
    assert.ok(await button("Preview SQL").isDisabled());
    await page.getByRole("button",{name:/^Direction 2 · /}).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await click("Preview SQL");
    await sql.waitFor();
    const original = await sql.innerText();
    assert.match(original,/name.* ASC,.*sku.* DESC/);
    assert.match(original,runtime==="go"?/kp_records/:/kp_documents/);
    await click("Earlier");
    assert.equal(await sql.count(),0);
    const unique = page.getByRole("checkbox",{name:"Unique combination"});
    await unique.check({force:true});
    await button("Preview SQL").focus();
    await page.keyboard.press("Enter");
    await sql.waitFor();
    assert.match(await sql.innerText(),/UNIQUE INDEX .*sku.* DESC,.*name.* ASC/);
    await sql.scrollIntoViewIfNeeded();
    assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth+1));
    assert.ok(await sql.evaluate((p) => p.clientHeight <= innerHeight * .42), "Long SQL must fit its viewport");
    const columns = await dialog.locator(".domain-column").evaluateAll((rows) =>
      rows.map((row) => [...row.querySelectorAll(".picker")].map((p)=>p.getBoundingClientRect().left)));
    assert.deepEqual(columns[0],columns[1]);
    await shot(runtime+"-"+width);
    await click("Save index");
    await button("Edit index sku, name").waitFor();
    await page.reload();
    await click("Edit index sku, name");
    assert.ok(await unique.isChecked());
    await click("Cancel");
  }
  assert.ok(!routes.some((route) => ["/database","/indexes","/apply","/generate"].includes(route)));
  await page.goto(origin);
  const session = await page.evaluate(async () => {
    const response = await fetch("/choose",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
    return (await response.json()).session;
  });
  await page.goto(origin+"/?view=indexes&module=crmSurvey#project="+session);
  await click("Add index");
  await click("Add column");
  await click("Preview SQL");
  await sql.waitFor();
  assert.match(await sql.innerText(),/WHERE module = 'crmSurvey'/);
  await click("Cancel");
  await click("Discard edits");
  assert.ok(!fs.existsSync(path.join(root,"migrations")));
  assert.deepEqual(errors,[]);
});
