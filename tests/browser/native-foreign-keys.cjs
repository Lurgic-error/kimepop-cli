const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
const fixture = require("../fixtures/native-foreign-keys.cjs");

test(
  "Go PostgreSQL native key review retains selection and distinguishes missing, inactive and unreadable keys",
  {
    skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO,
    timeout: 300000,
  },
  async (t) => {
    const { root, version, sql, allow, restrict, drop, install, assertUnchanged } = await fixture(t);
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const rootURL = "http://127.0.0.1:" + server.address().port;
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(25000);
    const errors = [];
    const reads = [];
    let checks = 0;
    const privateData =
      /kp_native|fixtureName|fixture_private|kp_target|kp_(?:reader|owner|denied)|postgres:\/\/|SELECT |constraintdef|repeated|password|token/i;
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("response", (response) => {
      if (!response.url().endsWith("/database") || response.request().method() !== "POST") return;
      const body = response.request().postDataJSON();
      if (!["read", "test", "catalog", "migration-history"].includes(body.action))
        errors.push("unexpected database request");
      if (body.action === "catalog") reads.push(response.text().then((body) => privateData.test(body)));
      if (body.operation === "reference-check") checks++;
    });
    const area = page.locator("main .inspection-result");
    const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).first();
    const check = button("Check recordId against crmRecord", area);
    const back = button("Back to references", area);
    const again = button("Check again", area);
    const search = area.getByRole("searchbox", { name: "Search references" });
    const show = async (title) => area.getByText(title, { exact: true }).waitFor();
    const capture = async (stage) => {
      assert.ok(!privateData.test(await area.innerText()));
      const layout = await area.evaluate((e) => {
        const body = e.closest(".body");
        // The inspection rows intentionally span the body gutter. Verify
        // both outside edges against the panel and each control against
        // its own client width, including the real scrolling main area.
        const nodes = [
          document.documentElement,
          e.closest("main"),
          body,
          ...body.querySelectorAll(".data-actions, .db-facts, .inspection-items, .data-row, button"),
        ];
        const uniform = [...e.querySelectorAll(".data-actions")].every((group) => {
          const boxes = [...group.children].map((a) => a.getBoundingClientRect());
          return boxes.every((a) => boxes.every((b) => Math.abs(a.y - b.y) > 1 || a.height === b.height));
        });
        const list = e.querySelector(".db-facts,.data-list");
        const flush =
          !list ||
          ["x", "right"].every(
            (k) => Math.abs(list.getBoundingClientRect()[k] - body.getBoundingClientRect()[k]) < 1,
          );
        return { overflow: nodes.map((n) => n.scrollWidth - n.clientWidth), uniform, flush };
      });
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, browserType.name() + "-foreign-key-" + stage + ".png"),
        });
      assert.ok(
        layout.uniform && layout.flush && layout.overflow.every((n) => n <= 1),
        "Check layout in " + stage + " " + JSON.stringify(layout),
      );
    };
    await page.goto(rootURL + "/");
    for (const name of ["Open project", "Choose folder…", "Console", "Database connections", "Test connection"])
      await button(name).click();
    await page.locator("main").getByText("Reachable", { exact: true }).waitFor();
    await button("Review migrations").click();
    const selector = page.getByRole("button", { name: /^Inspect module/ });
    await selector.click();
    const survey = page.getByRole("option", { name: "crmSurvey", exact: true });
    await survey.waitFor();
    await page.keyboard.press("Escape");
    await survey.waitFor({ state: "hidden" });
    assert.ok(await selector.evaluate((b) => document.activeElement === b));
    await selector.press("Enter");
    await survey.click();
    await button("Review references").press("Enter");
    await check
      .or(area.getByText("Reference status unknown", { exact: true }))
      .or(area.getByText("No eligible references", { exact: true }))
      .first()
      .waitFor();
    assert.equal(await check.count(), 1, "Offer an installed key check for this saved relational module");
    assert.equal(checks, 0);
    await search.fill("absent");
    await show("No matching references");
    await search.fill("crmRecord");
    await capture("list");
    await check.press("Enter");
    await show("Foreign key verified");
    await capture("verified");
    await back.press("Enter");
    await search.waitFor();
    assert.equal(await search.inputValue(), "crmRecord");
    assert.ok(await check.evaluate((b) => document.activeElement === b));
    await assertUnchanged();
    await drop();
    await check.click();
    await show("Foreign key missing");
    await capture("missing");
    await page.setViewportSize({ width: 768, height: 820 });
    await page.emulateMedia({ colorScheme: "dark" });
    await install("cascade");
    await again.click();
    await show("Foreign key differs");
    await capture("different");
    await drop();
    await install("pending");
    await again.click();
    await show("Foreign key not validated");
    await capture("unvalidated");
    await sql("ALTER TABLE public.kp_native_crmsurvey VALIDATE CONSTRAINT fixture_private_key");
    await sql("ALTER TABLE public.kp_native_crmsurvey DISABLE TRIGGER ALL");
    await again.click();
    await show("Foreign key inactive");
    await capture("inactive");
    await sql("ALTER TABLE public.kp_native_crmsurvey ENABLE TRIGGER ALL");
    await restrict();
    await again.click();
    await show("Foreign key not verified");
    await capture("restricted");
    await page.setViewportSize({ width: 320, height: 610 });
    await page.emulateMedia({ forcedColors: "active" });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await again.scrollIntoViewIfNeeded();
    await capture("narrow");
    await allow();
    await again.press("Enter");
    await show("Foreign key verified");
    assert.equal(checks, 7);
    await assertUnchanged();
    assert.ok(!(await Promise.all(reads)).some(Boolean));
    assert.deepEqual(errors, []);
    t.diagnostic(version);
  },
);
