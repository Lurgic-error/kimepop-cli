const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
test("workflow schedules and explicit expected scenarios survive a portable design", async (t) => {
  const host = await require("../../gui/server")({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const b = (name) => page.getByRole("button", { name, exact: true }),
    f = (name) => page.getByLabel(name, { exact: true });
  const base = "http://127.0.0.1:" + host.address().port;
  await page.goto(base + "/?view=schema");
  await b("Save design").waitFor();
  const { pilot } = await import("../../examples/regulatory/design.mjs");
  const d = pilot();
  delete d.modules[0].behavior.portal.timeline;
  delete d.modules[0].behavior.schedule;
  delete d.modules[0].behavior.release.delegation;
  delete d.modules[0].behavior.scenarios;
  await page.locator("#upload").setInputFiles({
    name: "fictional.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(d)),
  });
  await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
  await page.waitForFunction(() => localStorage.getItem("kimepop.design.1")?.includes("casework"));
  const route = (view) => {
    const url = new URL(page.url());
    url.searchParams.set("module", "submission");
    url.searchParams.set("view", view);
    return page.goto(url.href);
  };
  await page.goto(base + "/?view=architecture");
  await b("Integrations").click();
  await b("Edit send-casework-alerts").click();
  const trigger = b("Trigger · Command · issue");
  await trigger.press("Enter");
  await page.getByRole("option", { name: "Command · revoke", exact: true }).waitFor();
  await trigger.press("Escape");
  await trigger.waitFor({ timeout: 1200 });
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  assert.ok(await trigger.evaluate((el) => el === document.activeElement));
  await b("Cancel").click();
  await route("endpoints");
  await b("Configure release").click();
  await b("Delegation register · No delegation check").click({ timeout: 1800 });
  await page.getByRole("option", { name: "entitlements · mandate", exact: true }).click();
  await f("Required purpose").fill("release");
  await f("Grant length in minutes").fill("1441");
  await b("Review release").click();
  await page.getByRole("alert").filter({ hasText: /1440/ }).waitFor();
  await f("Grant length in minutes").fill("120");
  await b("Classification · Standard").click();
  await page.getByRole("option",{name:"Restricted",exact:true}).click();
  await b("Review release").click();
  await page.getByRole("alert").filter({hasText:/Restricted/}).waitFor();
  await f("Require a signed scan result").check({timeout: 1500});
  await f("Require signature verification").check();
  await f("Maximum file size in KiB").fill("8193");
  await b("Review release").click();
  await page.getByRole("alert").filter({hasText: /8192/}).waitFor();
  assert.ok(await f("Require a signed scan result").isChecked());
  await f("Maximum file size in KiB").fill("7680");
  for (const type of ["CSV", "PDF", "PNG", "JPEG"]) await f(type).uncheck();
  await b("Review release").click();
  assert.deepEqual((await page.getByRole("alert").allTextContents()).filter(Boolean), []);
  await b("Apply release").click();
  await b("Design portal").click();
  await f("withdraw · submitted → withdrawn").uncheck();
  await f("Show audit timeline").check({ timeout: 1800 });
  await b("Review portal").click();
  await b("Apply portal").click();
  await route("workflow");
  await b("Schedule checks").click();
  await f("First check in UTC").fill("2026-01-01T00:00:00Z");
  await f("Daily in a time zone").check({timeout:1500});
  await f("Time zone").fill("America/New_York");
  await f("Skip after (minutes)").fill("15");
  await f("Initial retry delay (seconds)").fill("30");
  await f("Notify a team when work is overdue").check();
  await f("Responsible team").fill("review");
  await f("Escalation team").fill("review");
  await f("Escalate after minutes").fill("60");
  await b("Review schedule").click();
  await page.getByRole("alert").filter({hasText:/different team/i}).waitFor();
  await f("Escalation team").fill("supervision");
  await b("Review schedule").click();
  await b("Save schedule").click();
  await route("rules");
  await b("Add scenario").click();
  await f("Scenario ID").fill("noDocument");
  await f("Fictional facts").fill('{"category":"academic"}');
  await b("Review scenario").click();
  await b("Save scenario").click();
  await page.reload();
  await b("Edit scenario noDocument").waitFor();
  const dl = page.waitForEvent("download");
  await b("Save design").click();
  const saved = JSON.parse(require("node:fs").readFileSync(await (await dl).path()));
  assert.equal(saved.modules[0].behavior.release.minutes, 120);
  assert.deepEqual(saved.modules[0].behavior.release.document, {
    formats:["txt"], maxKiB:7680, scan:true, signature:true, classification:"restricted",
  });
  assert.deepEqual(
    saved.modules[0].behavior.release.delegation,
    pilot().modules[0].behavior.release.delegation,
  );
  assert.equal(saved.modules[0].behavior.portal.timeline, true);
  assert.ok(saved.modules[0].behavior.portal.commands.includes("submit"));
  assert.ok(!saved.modules[0].behavior.portal.commands.includes("withdraw"));
  assert.equal(saved.modules[0].behavior.schedule.first, "2026-01-01T00:00:00Z");
  assert.equal(saved.modules[0].behavior.schedule.zone, "America/New_York");
  assert.equal(saved.modules[0].behavior.schedule.skipAfter, 15);
  assert.equal(saved.modules[0].behavior.schedule.backoff, 30);
  assert.deepEqual(saved.modules[0].behavior.schedule.notification,{
    team:"review", template:"overdue", escalation:"supervision", after:60
  });
  assert.equal(saved.modules[0].behavior.scenarios[0].expected, "deny");
  await b("Module · submission").click();
  await page.getByRole("option", { name: "receipt · releases", exact: true }).click();
  await b("Module · receipt · releases").waitFor();
  assert.equal(
    new URL(page.url()).searchParams.get("memberId"),
    d.architecture.services.find((s) => s.name === "releases").id,
  );
  await page.reload();
  await b("Module · receipt · releases").waitFor();
  await page.goBack();
  await b("Edit scenario noDocument").waitFor();
  assert.deepEqual(errors, []);
});
