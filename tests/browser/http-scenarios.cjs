const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path"),
  fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");
const { design, generate } = require("../fixtures/http-scenarios.cjs");
async function open(t, root) {
  const host = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(10000);
  const origin = "http://127.0.0.1:" + host.address().port;
  const route = origin + "/?view=rules&module=claim";
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = page.locator("dialog[open]").last();
  const choose = async (name, value) => {
    await dialog.getByRole("button", { name: new RegExp("^" + name + " · ") }).click();
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  const shot = async (label, target) => {
    await target.scrollIntoViewIfNeeded();
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, browserType.name() + "-" + label + ".png"),
      });
    assert.ok(
      await dialog.evaluate((d) =>
        [d, ...d.querySelectorAll(".body,.wf-layout,.wf-controls,.wf-block,.coverage-actions,button")].every(
          (e) => e.scrollWidth <= e.clientWidth + 2,
        ),
      ),
      label + " horizontal overflow",
    );
  };
  return { page, origin, route, button, dialog, choose, shot };
}
test("Node HTTP request editor preserves reviewed roles and commands and keeps local previews separate", async (t) => {
  const { page, route, button, dialog, choose, shot } = await open(t);
  const draft = await design("node", "postgres");
  draft.database = "mysql"; // The inactive Go choice must not gate this Node service.
  delete draft.modules[0].behavior.scenarios[0].requests;
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, draft);
  const writes = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") writes.push(r.method());
  });
  await page.goto(route);
  await button("Edit scenario routeCase").click();
  assert.equal(await button("Add HTTP request").count(), 1);
  await button("Add HTTP request").click();
  await button("Review scenario").click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: /command.*actor/i })
    .waitFor();
  const command = button("Command 1 · Choose");
  await command.press("Enter");
  await page.getByRole("option", { name: "submit", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await command.evaluate((el) => el === document.activeElement));
  await choose("Command 1", "submit");
  await choose("Actor 1", "anonymous");
  await choose("HTTP result 1", "401");
  await choose("Stored status 1", "draft");
  await shot("draft", button("Add HTTP request"));
  const geometry = () =>
    button("Remove HTTP request 1").evaluate((remove) => {
      const row = remove.parentElement,
        edge = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
      const heading = row.querySelector("strong").getBoundingClientRect(),
        trigger = remove.getBoundingClientRect();
      const sizes = [...remove.closest(".wf-block").querySelectorAll(".picker")].map((p) => p.offsetHeight);
      return (
        Math.abs(edge - trigger.right) <= 2 &&
        Math.abs(heading.y + heading.height / 2 - trigger.y - trigger.height / 2) <= 2 &&
        sizes.length === 4 &&
        new Set(sizes).size === 1
      );
    });
  assert.ok(await geometry(), "Request heading and remove action must share the full header");
  await page.setViewportSize({ width: 960, height: 760 });
  await page.emulateMedia({ forcedColors: "active" });
  await shot("contrast", button("Add HTTP request"));
  assert.ok(await geometry(), "Forced colors preserve the request group");
  await page.emulateMedia({ forcedColors: "none" });
  await page.keyboard.press("Escape");
  await button("Keep editing").click();
  assert.match(await dialog.innerText(), /anonymous/);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("320", button("Add HTTP request"));
  assert.ok(await geometry(), "Stacked request controls and heading");
  await button("Review scenario").click();
  const summary = await dialog.innerText();
  assert.doesNotMatch(summary, /go test/);
  assert.match(summary, /npm test/);
  assert.match(summary, /temporary SQLite/);
  await shot("review", button("Save scenario"));
  await button("Save scenario").press("Enter");
  await page.reload();
  const current = await page.evaluate(
    () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.scenarios[0],
  );
  assert.deepEqual(current.requests, [{ actor: "anonymous", command: "submit", code: 401, status: "draft" }]);
  await button("Run scenarios").click();
  await page.getByText(/Rule preview only/).waitFor();
  assert.deepEqual(writes, []);
});

test("Node unsupported HTTP stores retain rule previews with an explanation", async (t) => {
  const { page, route, button, dialog } = await open(t);
  const draft = await design("node", "mysql");
  draft.database = "sqlite";
  delete draft.modules[0].behavior.scenarios[0].requests;
  await page.addInitScript((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), draft);
  await page.goto(route);
  await button("Edit scenario routeCase").click();
  await dialog.getByText(/HTTP checks need a top-level business module/).waitFor();
  assert.equal(await button("Add HTTP request").count(), 0);
  await button("Cancel").click();
  await button("Run scenarios").click();
  await page.getByText("1 passed", { exact: true }).waitFor();
});

for (const runtime of ["node", "go"])
  test(
    runtime + " scenario coverage runs real generated requests and exports observed results only",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      timeout: 240000,
    },
    async (t) => {
      const { root } = await generate(t, runtime, "sqlite");
      const { page, origin, route, button, dialog, choose, shot } = await open(t, root);
      const res = await page.request.post(origin + "/choose", { headers: { Origin: origin }, data: {} });
      const session = (await res.json()).session;
      assert.ok(session);
      await page.goto(route + "#project=" + session);
      await button("Scenario coverage").click();
      await button("Run generated tests").waitFor();
      assert.match(await dialog.innerText(), /1 scenario · 3 unique operations · 5 requests planned/);
      await button("Run generated tests").click();
      assert.match(await dialog.innerText(), runtime === "node" ? /Node\.js/ : /Go/);
      await button("Back").click();
      await choose("Test target", "Rules only");
      await button("Run generated tests").click();
      await button("Start tests").press("Enter");
      await dialog.getByText("1 passed · 0 failed · 0 skipped", { exact: true }).waitFor({ timeout: 90000 });
      await choose("Test target", "Rules and HTTP");
      await button("Run generated tests").click();
      await button("Start tests").click();
      await dialog.getByText("2 passed · 0 failed · 0 skipped", { exact: true }).waitFor({ timeout: 90000 });
      await page.setViewportSize({ width: 768, height: 820 });
      await page.emulateMedia({ colorScheme: "dark" });
      await shot(runtime + "-result", button("Export results"));
      await button("Failures only").click();
      assert.ok(await button("Export results").isDisabled());
      await button("Failures only").click();
      const [download] = await Promise.all([page.waitForEvent("download"), button("Export results").click()]);
      const raw = fs.readFileSync(await download.path(), "utf8");
      assert.doesNotMatch(raw, /quantity|facts|Bearer|JWT_|DATABASE_URL|\.db|@/);
      const summary = JSON.parse(raw);
      assert.equal(summary.requests, 5);
      assert.equal(summary.checks.length, 2);
      assert.deepEqual(
        summary.checks.find((c) => c.kind === "http").calls.map((c) => c.status),
        [201, 401, 403, 200, 200],
      );
      assert.equal(summary.assertions, 19);
      assert.equal(summary.retries, 0);
    },
  );
