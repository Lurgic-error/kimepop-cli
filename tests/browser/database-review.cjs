// The full builder and CLI run on disposable service files at a private origin.
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/database-review.cjs");
const fs = require("node:fs"), path = require("node:path");
const test = require("node:test"), assert = require("node:assert/strict");
const gui = require("../../gui/server");

test("Node offline review finds a reference by field and shows its verified dependency", async (t) => {
  const { root } = fixture(t, "node", "index-pair", "postgres");
  const initial = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
  t.after(() => {
    if (initial === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = initial;
  });
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, colorScheme: "light" });
  page.setDefaultTimeout(12000);
  const calls = [];
  page.on("request", (r) => {
    const route = new URL(r.url()).pathname;
    if (r.method() === "POST" && route.startsWith("/fields/")) calls.push([route, r.postDataJSON().fileOnly]);
  });
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  for (const name of ["Open project", "Choose folder…", "Console", "Database connections", "Prepare offline revision"])
    await page.getByRole("button", { name, exact: true }).first().click();
  const drawer = page.locator("dialog[open]").last();
  const search = drawer.getByRole("searchbox", { name: "Search operations" });
  await search.fill("recordId");
  const row = drawer.locator(".revision-list li[data-index]");
  assert.equal(await row.count(), 1);
  const summary = row.locator("summary");
  assert.equal(await summary.innerText(), "field-review · crmSurvey · Add field · crmSurvey.recordId");
  await summary.press("Enter");
  const facts = await row.locator("dl").innerText();
  assert.match(facts, /Declared in the saved schema/);
  assert.match(facts, /Storage\s+kp_documents/);
  assert.match(facts, /Depends on\s+crmRecord/);
  assert.equal(await row.locator("pre").innerText(), "add crmSurvey.recordId");
  assert.doesNotMatch(facts, /kp_records|CREATE INDEX/);
  if (process.env.KP_EVIDENCE) {
    await row.locator("dl").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "node-reference-change.png") });
  }
  await drawer.getByRole("button", { name: "Clear filters", exact: true }).click();
  assert.equal(await search.inputValue(), "");
  assert.ok(await drawer.locator("details[open] > summary:focus").count());
  await page.keyboard.press("Escape");
  assert.deepEqual(calls, [["/fields/revision", true]]);
  assert.equal(fs.existsSync(path.join(root, "migrations")), false);
});

test("connection selection stays separate from testing and attributable offline migration review", {
  skip: !process.env.KIMEPOP_GO,
}, async (t) => {
  const { root, run } = fixture(t);
  process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
  const dir = process.env.KP_EVIDENCE;
  const capture = async (name) => {
    if (dir) await page.screenshot({path: path.join(dir, (process.env.KP_DB_SHOTS || "review-") + name + ".png")});
  };
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, colorScheme: "dark" });
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  const dialog = page.locator("dialog[open]").last();
  const click = (name) => button(name).click();
  await click("Open project");
  await click("Choose folder…");
  await click("Console");
  await click("Database connections");
  await button("Add connection").waitFor();
  await capture("connections");
  const text = await page.locator("main").innerText();
  assert.match(text, /Selected profile[\s·]+Project environment/i);
  assert.match(text, /Connection test[\s·]+Unconfigured/i);
  assert.doesNotMatch(text, /Active connection/);
  assert.match(text, /Schema comparison[\s·]+Not checked/i);
  assert.match(text, /Apply permission[\s·]+Not checked/i);
  await click("Configure connection");
  await page.getByLabel("Connection name", { exact:true }).waitFor();
  await page.keyboard.press("Escape");
  await click("Prepare offline revision");
  const baseline = JSON.parse(run(["migrate", "diff", "--json"]));
  const n = baseline.operations.length;
  const search = page.getByRole("searchbox", {name:"Search operations"});
  await search.waitFor();
  await capture("baseline");
  assert.match(await dialog.innerText(), new RegExp(n + " of " + n + " operations"));
  assert.match(await dialog.innerText(), /Source only/);
  const safety = dialog.locator(".revision-safety");
  assert.equal(await safety.count(), 1, "File preparation must distinguish local and database writes");
  await safety.locator("summary").click();
  assert.match(await safety.innerText(), /No database transaction/);
  assert.match(await safety.innerText(), /PostgreSQL/);
  assert.match(await safety.innerText(), /kp_records/);
  assert.match(await safety.innerText(), /during a later apply/);
  assert.doesNotMatch(await safety.innerText(), /[0-9]+ records checked|Compared/);
  await capture("source-boundaries");
  await safety.locator("summary").click();
  const summaries = dialog.locator(".revision-list li summary");
  const labels = await summaries.allTextContents();
  assert.equal(new Set(labels).size, labels.length, "Each collapsed operation has a distinct label");
  const select = async (name, value) => {
    await dialog.getByRole("button",{name:new RegExp("^"+name+" · ")}).click({timeout:3000});
    await page.getByRole("option",{name:value,exact:true}).click();
  };
  await select("Group operations","Group by module");
  await select("Field","createdAt");
  await select("Sort operations","By origin");
  const matching = baseline.operations.filter((o) => o.fields?.some((f) => f.name === "createdAt"));
  assert.ok(matching.length);
  assert.match(await dialog.innerText(),new RegExp(matching.length + " of " + n + " operations"));
  assert.equal(await summaries.count(), matching.length);
  assert.equal(await dialog.locator(".operation-group").count(), new Set(matching.map((op) => op.module)).size);
  await capture("groups");
  await click("Clear filters");
  assert.match(await dialog.innerText(),new RegExp(n+" of "+n+" operations"));
  const header = dialog.locator("summary").filter({hasText:"field-review · crmEntry · Create index · isArchived ↑, createdAt ↓"}).first();
  for (const q of ["crmEntry", "isArchived", "createdAt"]) {
    await search.fill(q);
    await header.waitFor();
  }
  await header.focus();
  await page.keyboard.press("Enter");
  const details = header.locator("..");
  assert.equal(await details.getAttribute("open"), "");
  assert.match(await details.innerText(), /kp_records/);
  assert.match(await details.innerText(), /WHERE module = 'crmEntry'/);
  assert.match(await details.innerText(), /Generated/);
  await capture("expanded");
  const connected = await details.evaluate((d) => {
    const left = d.closest("li").getBoundingClientRect().left;
    return d.querySelector("dl").getBoundingClientRect().left === left;
  });
  assert.ok(connected, "Operation detail dividers must touch the parent frame");
  await click("Clear filters");
  assert.equal(await details.getAttribute("open"), "");
  assert.equal(await search.inputValue(), "");
  assert.ok(await header.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight;
  }));
  await search.fill("no matching operation");
  assert.match(await dialog.innerText(), /No matching operations/);
  await search.fill("isArchived");
  for (const [width,height,colorScheme] of [[1807,1315,"light"],[1120,780,"dark"],[768,900,"light"],[320,740,"dark"]]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await search.scrollIntoViewIfNeeded();
    const options = dialog.locator("summary").filter({hasText:"Filter and sort"});
    assert.equal(await options.count(),1);
    assert.equal(await options.locator("..").evaluate((e) => e.open),width >= 768);
    if (width === 320) {
      await options.focus();
      await page.keyboard.press("Enter");
      assert.ok(await page.getByRole("button",{name:"Module · All modules"}).isVisible());
      await page.keyboard.press("Enter");
      await search.focus();
    }
    await capture("operations-"+width);
    assert.ok(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  const original = await search.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  await page.evaluate(() => {
    const textControls = [...document.querySelectorAll("dialog[open] *:not(svg):not(path)")];
    const size = textControls.map((e) => parseFloat(getComputedStyle(e).fontSize));
    textControls.forEach((e,i) => e.style.fontSize = 2*size[i]+"px");
  });
  await page.emulateMedia({forcedColors:"active", reducedMotion:"reduce"});
  assert.equal(await search.evaluate((e) => parseFloat(getComputedStyle(e).fontSize)), original * 2);
  await search.focus();
  await search.scrollIntoViewIfNeeded();
  assert.ok(await search.evaluate((e) => {
    const r=e.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight && r.left>=0 && r.right<=innerWidth;
  }));
  await capture("operations-320-text200");
  assert.ok(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  await page.keyboard.press("Escape");
  // Native search inputs can consume the first Escape to clear their text.
  if (await search.isVisible() && await search.inputValue() === "") await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden",timeout:3000});
  assert.ok(!fs.existsSync(path.join(root, "migrations")));
  await page.emulateMedia({forcedColors:"none"});
  await page.setViewportSize({width:1120, height:780});
  await click("Review migrations");
  const dictionary = page.getByRole("searchbox", {name:"Search dictionary"});
  await dictionary.waitFor();
  const fields = page.locator("section").filter({has:dictionary}).last();
  assert.equal(await fields.locator(".data-row").count(), 25);
  await dictionary.fill("crmSurvey.rating");
  assert.equal(await fields.locator(".data-row").count(), 1);
  await dictionary.fill("no-result");
  assert.match(await fields.innerText(), /No matching fields/);
  await dictionary.clear();
  assert.equal(await fields.locator(".data-row").count(), 25);
  await click("Next fields");
  assert.match(await fields.innerText(), /26–50 of 106 fields/);
  assert.deepEqual(errors, []);
});

test("synthetic index-heavy comparison has 219 operations and 111 identifiable index controls", {
  skip: !process.env.KIMEPOP_GO,
}, async (t) => {
  const { root, run } = fixture(t,"go","comparison");
  const baseline = JSON.parse(run(["migrate","diff","--json"]));
  const indexes = baseline.operations.filter((v) => v.operation === "Create index");
  assert.equal(baseline.operations.length,219);
  assert.equal(indexes.length,111);
  process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root),"private");
  const server = await gui({port:"0",chooseFolder:async () => root});
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1807,height:1315},colorScheme:"dark"});
  page.setDefaultTimeout(18000);
  const click = (name) => page.getByRole("button",{name,exact:true}).first().click();
  await page.goto("http://127.0.0.1:"+server.address().port+"/");
  for (const item of ["Open project","Choose folder…","Console","Database connections","Prepare offline revision"])
    await click(item);
  await click("Operation · All operations");
  await page.getByRole("option",{name:"Create index",exact:true}).click();
  const drawer = page.locator("dialog[open]").last();
  const labels = drawer.locator(".revision-list summary");
  // Native <summary> has a platform-specific disclosure role. Verify names on
  // both pages, including Chromium's actual accessibility tree.
  async function readIndexes() {
    const batch = await labels.evaluateAll((summaries) => summaries.map((summary) => ({
      position: Number(summary.closest("li").dataset.index),
      text: summary.innerText,
      name: summary.getAttribute("aria-label") || summary.innerText,
    })));
    let disclosures;
    if (browserType.name() === "chromium") {
      const session = await page.context().newCDPSession(page);
      const { nodes } = await session.send("Accessibility.getFullAXTree");
      await session.detach();
      disclosures = new Set(nodes.filter((n) => !n.ignored && n.role.value === "DisclosureTriangle")
        .map((n) => n.name?.value));
    }
    for (const {position, name, text} of batch) {
      const op = baseline.operations[position];
      assert.equal(op.operation, "Create index");
      const columns = (op.fields || []).map(({name, direction}) =>
        name + ({ASC: " ascending", DESC: " descending"}[direction] || ""));
      const expected = [baseline.service, op.module || "Shared", op.operation, columns.join(", ") || op.object].join(" · ");
      assert.equal(name, expected, "The accessible name must identify the owner and each sort direction");
      if (disclosures) assert.ok(disclosures.has(expected), "Missing native disclosure name for " + text);
      assert.ok(!/ascending|descending/.test(text), "Keep visual labels compact");
    }
    return batch.map((s) => s.text);
  }
  const names = await readIndexes();
  assert.equal(names.length,100);
  assert.match(await drawer.innerText(), /111 of 219 operations/);
  if (process.env.KP_EVIDENCE)
    await page.screenshot({path:path.join(process.env.KP_EVIDENCE,"synthetic-219-111.png")});
  await click("Next operations");
  names.push(...await readIndexes());
  assert.equal(names.length,111);
  assert.equal(new Set(names).size,111);
  assert.ok(names.every((s) => s.startsWith("field-review · ") && s.includes(" · Create index · ")));
  const search = drawer.getByRole("searchbox",{name:"Search operations"});
  for (const text of ["crmEntry","isArchived","createdAt"]) {
    await search.fill(text);
    await labels.filter({hasText:"crmEntry · Create index · isArchived ↑, createdAt ↓"}).first().waitFor();
  }
  const item = labels.filter({hasText:"crmEntry · Create index · isArchived ↑, createdAt ↓"}).first();
  await item.click();
  const expanded = item.locator("..");
  const facts = await expanded.locator(".db-fact").evaluateAll((items) => Object.fromEntries(
    items.map((el) => [el.querySelector("dt").textContent, el.querySelector("dd").textContent])));
  const op = indexes.find((x) => x.module === "crmEntry" && x.fields?.[0].name === "isArchived" &&
    x.fields?.[1]?.name === "createdAt");
  assert.equal(facts.Storage, op.table);
  assert.equal(facts.Object, op.object);
  assert.equal(facts.Expression, op.expression);
  assert.equal(facts.Predicate, op.predicate);
  assert.equal(facts["Depends on"], "kp_records");
  assert.equal(facts.Uniqueness, "Non-unique");
  assert.match(facts.Origin, /Generated/);
  assert.equal(await expanded.locator("pre").textContent(), op.sql);
  assert.match(await expanded.innerText(), /isArchived is the leading column/);
  assert.match(await expanded.innerText(), /WHERE module = 'crmEntry'/);
  await click("Clear filters");
  assert.ok(await item.evaluate((s) => s.parentElement.open && document.activeElement === s));
  await click("Open crmEntry");
  await page.waitForURL((url) => url.searchParams.get("module") === "crmEntry");
  assert.ok(!fs.existsSync(path.join(root,"migrations")));
});
