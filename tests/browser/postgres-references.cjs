const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const setup = require("../fixtures/postgres-references.cjs");

for (const runtime of ["go","node"]) test(runtime + " PostgreSQL reference checks show missing targets, unknowns, recovery and scoped access", {
  skip: !process.env.KP_PRIVATE_PG_BIN || (runtime === "go" && !process.env.KIMEPOP_GO),
  timeout: 300000,
}, async (t) => {
  const { root, table, version, sql, link, missing, valid, snapshot, unchanged, volume, resetVolume } = await setup(t, runtime);
  const server = await host({ port:"0", chooseFolder:async () => root });
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:"reduce"});
  page.setDefaultTimeout(25000);
  const leaks = [], errors = [];
  let checks = 0;
  const forbidden = /fixtureName|kp_(?:reader|owner|denied)|physical-only-fixture|public-link-fixture|overflow-|postgres:\/\/|SELECT |::jsonb| -> |repeated|inspectRecordId|inspectReferences/i;
  page.on("pageerror",e => errors.push(e.name));
  page.on("response", r => {
    if (!r.url().endsWith("/database") || r.request().method() !== "POST") return;
    const body = r.request().postDataJSON();
    if (body.operation === "reference-check") checks++;
    if (body.action === "catalog") leaks.push(r.text().then(text => forbidden.test(text)));
    if (!["read","test","catalog","migration-history"].includes(body.action)) errors.push("unexpected database action");
  });
  for (const p of ["/postgres-references.js","/gui/postgres-references.js"]) {
    const r = await page.request.get(origin+p);
    assert.equal(r.ok(),false, "Server-only helpers must stay private");
  }
  const result = page.locator("main .inspection-result");
  const button = (name,scope = page) => scope.getByRole("button",{name,exact:true}).first();
  const picker = page.getByRole("button",{name:/^Inspect module/});
  const review = button("Review references");
  const check = button("Check recordId against crmRecord",result);
  const search = result.getByRole("searchbox",{name:"Search references"});
  const again = button("Check again",result);
  async function shot(name) {
    assert.ok(!forbidden.test(await result.innerText()));
    const okay = await result.evaluate(e => {
      const body = e.closest(".body");
      const fits = [document.documentElement,document.querySelector("main"),body].every(el => el.scrollWidth <= el.clientWidth+1);
      const uniform = [...body.querySelectorAll(".data-actions")].every(group => {
        const boxes = [...group.children].map(el => el.getBoundingClientRect());
        return boxes.every(box => boxes.every(b => Math.abs(box.y-b.y) > 1 || (box.height===b.height && Math.abs(box.width-b.width)<1)));
      });
      const list = e.querySelector(".db-facts,.data-list");
      const flush = !list || ["x","right"].every(k => Math.abs(list.getBoundingClientRect()[k]-body.getBoundingClientRect()[k])<1);
      return {fits,uniform,flush};
    });
    assert.deepEqual(okay,{fits:true,uniform:true,flush:true},name);
    if (process.env.KP_EVIDENCE)
      await page.screenshot({path:path.join(process.env.KP_EVIDENCE,runtime+"-"+name+".png")});
  }
  const choose = async name => {
    await picker.click();
    await page.getByRole("option",{name,exact:true}).click();
  };
  const original = await snapshot();
  await page.goto(origin + "/");
  for (const name of ["Open project","Choose folder…","Console","Database connections","Test connection"])
    await button(name).click();
  await page.locator("main").getByText("Reachable",{exact:true}).waitFor();
  await button("Review migrations").click();
  await page.getByText("PostgreSQL inspection",{exact:true}).waitFor();
  assert.equal(await review.count(),1,"Offer a scoped reference review after a successful connection test");
  assert.ok(await review.isDisabled());
  await picker.press("Enter");
  await page.getByRole("option",{name:"crmSurvey",exact:true}).waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await picker.evaluate(el => el === document.activeElement));
  await choose("crmRecord");
  await review.click();
  await result.getByText("No eligible references",{exact:true}).waitFor();
  await choose("crmSurvey");
  assert.equal(await result.innerText(),"");
  await review.press("Enter");
  await check.waitFor();
  assert.equal(checks,0,"Listing links should not scan records");
  await shot("list");
  await search.fill("absent");
  await result.getByText("No matching references",{exact:true}).waitFor();
  await search.fill("crmRecord");
  await check.press("Enter");
  await result.getByText("No missing targets",{exact:true}).waitFor();
  assert.match(await result.innerText(),/Not set\s+1/);
  assert.match(await result.innerText(),/Matched\s+1/);
  await unchanged(original);
  await link("second",missing);
  const broken = await snapshot();
  await again.click();
  await result.getByText("Missing targets",{exact:true}).waitFor();
  assert.match(await result.innerText(),/Target not found\s+1/);
  await shot("orphan");
  await page.setViewportSize({width:768,height:870});
  await page.emulateMedia({colorScheme:"dark"});
  await shot("dark");
  assert.deepEqual(await review.evaluate(el => {
    const rows = {};
    for (const button of el.parentElement.children) {
      const y = Math.round(button.getBoundingClientRect().y);
      rows[y] = (rows[y] || 0) + 1;
    }
    return Object.values(rows);
  }),[2,2],"Four inspection actions share two balanced tablet rows");
  await button("Back to references",result).click();
  await check.waitFor();
  assert.equal(await search.inputValue(),"crmRecord");
  assert.ok(await check.evaluate(el => el === document.activeElement));
  await unchanged(broken);
  await link("second",valid);
  const repaired = await snapshot();
  await page.setViewportSize({width:320,height:680});
  await page.evaluate(() => document.documentElement.style.fontSize="200%");
  await page.emulateMedia({forcedColors:"active"});
  await check.scrollIntoViewIfNeeded();
  await shot("compact");
  await check.press("Enter");
  await result.getByText("No missing targets",{exact:true}).waitFor();
  assert.match(await result.innerText(),/Matched\s+2/);
  assert.match(await result.innerText(),/Target not found\s+0/);
  await shot("forced");
  await unchanged(repaired);
  await page.evaluate(() => document.documentElement.style.fontSize="100%");
  await page.setViewportSize({width:1220,height:900});
  await page.emulateMedia({forcedColors:"none",colorScheme:"light"});
  await volume("crmRecord");
  await again.click();
  await result.getByText("Reference status unknown",{exact:true}).waitFor();
  assert.match(await result.innerText(),/5,000/);
  assert.doesNotMatch(await result.innerText(),/No missing targets|Matched\s+\d/);
  await shot("limited");
  await resetVolume();
  await sql("REVOKE SELECT ON "+table+" FROM kp_reader");
  await again.click();
  await button("Retry inspection",result).waitFor();
  assert.match(await result.innerText(),/Reference status unknown/);
  assert.doesNotMatch(await result.innerText(),/No missing targets|Matched\s+\d/);
  await shot("denied");
  await sql("GRANT SELECT ON "+table+" TO kp_reader");
  await button("Retry inspection",result).click();
  await result.getByText("No missing targets",{exact:true}).waitFor();
  assert.equal(checks,6);
  // A response started against an earlier module must never replace the
  // selected module, even after the database completed a genuine check.
  let notify, resume;
  const started = new Promise(resolve => { notify = resolve; });
  const pause = new Promise(resolve => { resume = resolve; });
  await page.route("**/database",async route => {
    if (route.request().postDataJSON()?.operation !== "reference-check") return route.continue();
    const response = await route.fetch();
    notify();
    await pause;
    await route.fulfill({response});
  });
  await again.click();
  await started;
  const response = page.waitForResponse(r => r.url().endsWith("/database") &&
    r.request().postDataJSON()?.operation === "reference-check");
  try {
    await choose("crmRecord");
    await review.click();
    await result.getByText("No eligible references",{exact:true}).waitFor();
  } finally { resume(); }
  await (await response).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.match(await picker.innerText(),/crmRecord/);
  assert.match(await result.innerText(),/No eligible references/);
  assert.doesNotMatch(await result.innerText(),/crmSurvey|No missing targets/);
  assert.equal(checks,7);
  await unchanged(repaired);
  assert.deepEqual(errors,[]);
  assert.ok((await Promise.all(leaks)).every(found => !found));
  t.diagnostic(version + " · 7 explicit aggregate checks · late result ignored · 1440, 768 dark, 320 CSS px at 200% text, reduced motion");
});
