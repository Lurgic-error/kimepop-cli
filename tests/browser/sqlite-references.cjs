const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { host, privateHome } = require("../fixtures/source-history.cjs");
test(
  "Node SQLite reviews a foreign key separately and recovers a lost application response",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
    timeout: 240000,
  },
  async (t) => {
    delete process.env.DATABASE_URL;
    const { root, keys } = require("../fixtures/sqlite-references.cjs")(t);
    privateHome(t, path.dirname(root));
    const app = await host(root);
    t.after(app.close);
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(18000);
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.goto(app.origin + "/?view=indexes&module=crmSurvey#project=" + app.session);
    await button("Add index").waitFor();
    assert.equal(await button("Inspect foreign keys").count(), 1);
    await button("Inspect foreign keys").click();
    await button("Review foreign keys").waitFor();
    assert.ok((await page.locator("main").innerText()).includes("recordId → crmRecord"));
    for (const [width, scale] of [
      [1440, 100],
      [768, 100],
      [320, 200],
    ]) {
      await page.setViewportSize({ width, height: 850 });
      await page.emulateMedia({ colorScheme: width === 1440 ? "light" : "dark", reducedMotion: "reduce" });
      await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), scale);
      await button("Review foreign keys").press("Enter");
      const modal = page.locator("dialog[open]").last();
      await modal.waitFor();
      assert.match(await modal.innerText(), /1 record checked/);
      assert.doesNotMatch(await modal.innerText(), /kp_fk_/);
      assert.ok(
        await modal.evaluate((el) =>
          [el, ...el.querySelectorAll("button,.body")].every((x) => x.scrollWidth <= x.clientWidth + 1),
        ),
      );
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "references-" + width + ".png") });
      await page.keyboard.press("Escape");
      assert.equal(keys().length, 0);
    }
    let writes = 0;
    await page.route("**/indexes", async (route) => {
      if (route.request().postDataJSON().action !== "apply") return route.continue();
      writes++;
      const result = await route.fetch();
      assert.equal(result.status(), 200);
      await route.abort();
    });
    await button("Review foreign keys").click();
    await button("Apply foreign keys").click();
    await button("Check status").waitFor();
    await page.reload();
    await button("Check status").click();
    await page.getByText(/Migration verified. Inspect/).waitFor();
    assert.equal(keys().length, 1);
    assert.equal(writes, 1);
    await button("Inspect foreign keys").click();
    await page.getByText("Database verified", { exact: true }).waitFor();
    assert.equal(await button("Review foreign keys").count(), 0);
  },
);
