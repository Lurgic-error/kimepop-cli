const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");

test(
  "guided service setup opens the selected owner and restores the step, filter and keyboard target",
  { timeout: 180000 },
  async (t) => {
    const { origin, pick } = await setup(t, "node", "standalone");
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.setDefaultTimeout(12000);
    const btn = (name, at = page) => at.getByRole("button", { name, exact: true }).first();
    const detail = page
      .locator("#editor")
      .filter({ has: page.getByRole("heading", { level: 1, name: "Set up identity" }) });
    const search = page.getByLabel("Find services");
    async function capture(name) {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.deepEqual(
        await page.evaluate(() =>
          Array.from(
            document.querySelectorAll(
              "#editor,#module,.setup-steps button,.member-actions, .member-actions button",
            ),
          )
            .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.getAttribute("class")),
        ),
        [],
      );
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "workspace-setup-" + name + ".png"),
        });
    }
    await page.goto(origin + "/?view=workspace#project=" + (await pick()));
    const issuer = btn("Set up identity");
    await issuer.waitFor();
    const rows = page.locator("#member-list .service-row");
    const counts = rows.locator(".member-modules");
    assert.deepEqual(await counts.allTextContents(), ["1 module", "1 module", "3 modules"]);
    assert.doesNotMatch(await page.locator("#member-list").innerText(), /supplier|product|sessions/i);
    await capture("all");
    await search.fill("sessions");
    assert.equal(await rows.count(), 1);
    assert.equal(await counts.innerText(), "3 modules");
    await issuer.press("Enter");
    await detail.waitFor();
    for (const name of ["users", "roles", "sessions"])
      await btn("Open module " + name, detail).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("member"), "identity");
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await capture("steps");
    await btn("Database connections", detail).click();
    await page.getByRole("heading", { name: "Database connections", exact: true }).first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "connections");
    await btn("All services").click();
    await detail.waitFor();
    const current = btn("Database connections", detail);
    await page.waitForFunction(() => document.activeElement?.textContent.includes("Database connections"));
    assert.ok(await current.evaluate((el) => document.activeElement === el));
    await page.keyboard.press("Escape");
    await detail.waitFor({ state: "hidden" });
    assert.equal(await search.inputValue(), "sessions");
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "Set up identity",
    );
    await page.getByText("Stopped", { exact: true }).first().waitFor();
    await search.fill("");
    await page.setViewportSize({ width: 768, height: 880 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await capture("tablet");
    assert.deepEqual(await counts.allTextContents(), ["1 module", "1 module", "3 modules"]);
    await page.setViewportSize({ width: 320, height: 540 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await capture("small");
    assert.deepEqual(await counts.allTextContents(), ["1 module", "1 module", "3 modules"]);
    await btn("Set up vendors").click();
    const consumer = page
      .locator("#editor")
      .filter({ has: page.getByRole("heading", { level: 1, name: "Set up vendors" }) });
    await consumer.waitFor();
    await capture("small-detail");
    await btn("Users & authentication", consumer).scrollIntoViewIfNeeded();
    await page.emulateMedia({ forcedColors: "active" });
    await capture("contrast");
    await page.route("**/service", (route) => route.abort(), { times: 1 });
    await btn("API testing", consumer).click();
    const feedback = consumer.getByText("Connection lost. Refresh the workspace to check your selection.");
    await feedback.waitFor();
    assert.ok(
      await feedback.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return document.activeElement === element && rect.top >= 0 && rect.bottom <= innerHeight;
      }),
      "the failed selection must bring the error into focus on a short screen",
    );
    await capture("service-error");
    await page.keyboard.press("Escape");
    await consumer.waitFor({ state: "hidden" });
    assert.ok(await btn("Set up vendors").evaluate((element) => document.activeElement === element));
    assert.deepEqual(errors, []);
  },
);
