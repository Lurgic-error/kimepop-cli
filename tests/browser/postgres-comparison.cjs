const assert = require("node:assert/strict");
const test = require("node:test");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const prepare = require("../fixtures/postgres-comparison.cjs");
const path = require("node:path");

for (const runtime of ["node", "go"]) test(runtime + " PostgreSQL version comparison keeps a draft separate, identifies incompatible history and returns to the source", {
  skip: !process.env.KP_PRIVATE_PG_BIN || (runtime === "go" && !process.env.KIMEPOP_GO),
  timeout: 180000,
}, async (t) => {
  const { root, snapshot, unchanged, previousSource, version, edit } = await prepare(t, runtime);
  const server = await host({ port:"0", chooseFolder:async () => root });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const errors = [];
  let comparisons = 0;
  async function open() {
    const page = await browser.newPage({ viewport:{ width:1440, height:900 }, reducedMotion:"reduce" });
    page.setDefaultTimeout(45000);
    const chosen = await page.request.post(origin + "/choose", { data:{}, headers:{ Origin:origin } });
    assert.equal(chosen.status(), 200);
    const { session } = await chosen.json();
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (req) => {
      const route = new URL(req.url()).pathname;
      if (req.method() !== "POST") return;
      if (route === "/fields/revision") {
        const body = req.postDataJSON();
        if (body.compareOnly !== true || body.wholeProject !== true || !body.settings) errors.push("unscoped");
        comparisons++;
      } else if (route === "/database" && !["read","migration-history"].includes(req.postDataJSON().action))
        errors.push("database action");
      else if (["/fields/apply","/apply","/numbers/apply","/indexes","/generate"].includes(route)) errors.push("write");
    });
    const button = (name, parent = page) => parent.getByRole("button", { name, exact:true });
    const trigger = button("Compare versions");
    const drawer = page.getByRole("dialog", { name:"Schema comparison" });
    const capture = async (label) => {
      assert.doesNotMatch(await drawer.innerText(), /fixtureName|kp_reader|kp_denied|kp_owner|postgres:\/\/|repeated|[a-f0-9]{64}/i);
      if (process.env.KP_EVIDENCE) await page.screenshot({
        path:path.join(process.env.KP_EVIDENCE, runtime + "-" + label + ".png"),
      });
      assert.deepEqual(await drawer.evaluate((el) => [el, ...el.querySelectorAll("dl,dd,button,header")]
        .filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => [e.tagName, e.clientWidth, e.scrollWidth])), []);
      assert.ok(await drawer.evaluate((el) => {
        const rects = [...el.querySelectorAll(".data-actions button")].map((e) => e.getBoundingClientRect());
        return rects.every((a) => rects.every((b) => a.top !== b.top || a.height === b.height));
      }), "Sibling actions on the same row must match height");
    };
    const before = comparisons;
    await page.goto(origin + "/?view=migrations#project=" + session);
    await page.getByRole("searchbox", {name:"Search dictionary"}).waitFor();
    assert.equal(await trigger.count(), 1, "An explicit, read-only version comparison is available");
    assert.equal(comparisons, before, "Opening the page must not start a live comparison");
    return { page, drawer, trigger, button, capture };
  }
  const restore = previousSource();
  try {
    const before = await snapshot();
    const { page, drawer, trigger, capture, button } = await open();
    await trigger.press("Enter");
    await drawer.getByText("Migration history conflict", { exact:true }).waitFor();
    assert.match(await drawer.innerText(), /No revision files/);
    assert.match(await drawer.innerText(), /restore the original revision files/i);
    assert.match(await drawer.innerText(), /not verified/i);
    await capture("history");
    await button("Check connection", drawer).click();
    await page.waitForURL((u) => u.searchParams.get("view") === "connections");
    await page.goBack();
    await trigger.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent.includes("Compare versions"));
    assert.equal(comparisons, 1, "Back must not repeat the check");
    await unchanged(before);
    await page.close();
  } finally { restore(); }
  const before = await snapshot();
  const { page, drawer, trigger, capture, button } = await open();
  await trigger.click();
  await drawer.getByText("Saved revisions match", {exact:true}).waitFor();
  assert.match(await drawer.innerText(), /1 applied · 0 pending/);
  assert.match(await drawer.innerText(), /2 records checked/);
  assert.match(await drawer.innerText(), /Read.only/);
  await capture("saved");
  await page.keyboard.press("Escape");
  await drawer.waitFor({state:"hidden"});
  assert.ok(await trigger.evaluate((e) => e === document.activeElement));
  const search = page.getByRole("searchbox", {name:"Search dictionary"});
  await search.fill("crmSurvey.notes");
  await button("Open crmSurvey.notes").click();
  await page.waitForURL((u) => u.searchParams.get("module") === "crmSurvey");
  await page.locator("input:focus").fill("notesDraft");
  await page.goBack();
  await search.waitFor();
  assert.equal(await search.inputValue(), "crmSurvey.notes");
  await page.emulateMedia({colorScheme:"dark"});
  await page.setViewportSize({width:768,height:760});
  await trigger.click();
  await drawer.getByText("Saved revisions match", {exact:true}).waitFor();
  assert.match(await drawer.innerText(), /Draft excluded/);
  assert.match(await drawer.innerText(), /1 added · 1 removed/);
  await capture("draft-dark");
  await page.setViewportSize({width:320,height:520});
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.emulateMedia({forcedColors:"active"});
  await button("Open schema", drawer).focus();
  await capture("draft-forced");
  await button("Open schema", drawer).press("Enter");
  await page.waitForURL((u) => u.searchParams.get("view") === "schema");
  assert.equal(new URL(page.url()).searchParams.get("module"), "crmSurvey");
  await page.goBack();
  await search.waitFor();
  assert.equal(await search.inputValue(), "crmSurvey.notes");
  assert.equal(await button("Open crmSurvey.notesDraft").count(), 1);
  assert.equal(comparisons, 3);
  assert.deepEqual(errors, []);
  await unchanged(before);
  await page.close();
  await edit((fields) => { fields.find((f) => f.name === "notes").required = true; });
  const prior = await snapshot();
  const blocked = await open();
  await blocked.trigger.click();
  await blocked.drawer.getByText("Stored values need a backfill", {exact:true}).waitFor();
  assert.match(await blocked.drawer.innerText(), /Not verified/);
  await blocked.capture("backfill");
  await blocked.button("Review fields", blocked.drawer).click();
  await blocked.page.getByRole("dialog", {name:"Schema migration"}).waitFor();
  assert.deepEqual(errors, []);
  await unchanged(prior);
  t.diagnostic(version + " · draft excluded, saved source compared, history conflict confirmed, no writes");
});
