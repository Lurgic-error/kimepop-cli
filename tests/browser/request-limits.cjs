const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");
const settings = require("../../gui/settings");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " reviews per-minute API limits, reconciles a lost reply and scopes the result to one service",
    { timeout: 90_000 },
    async (t) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-limit-gui-"));
      const original = process.env;
      process.env = { ...original, KIMEPOP_GUI_HOME: home };
      delete process.env.KIMEPOP_TRAFFIC_POLICY;
      t.after(() => {
        process.env = original;
        fs.rmSync(home, { recursive: true, force: true });
      });
      const { root, request, origin, read } = await setup(t, runtime);
      const open = async (name) =>
        (await request("/service", { name, revision: (await read()).revision })).session;
      const session = await open("catalog");
      const saved = async (id = session) =>
        (await request("/settings", { action: "read" }, 200, id)).requestLimits;
      assert.deepEqual(await saved(), { source: "available", limits: {} });
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
        reducedMotion: "reduce",
        colorScheme: runtime === "go" ? "dark" : "light",
      });
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const label = (name) => page.getByLabel(name, { exact: true });
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const current = label("Requests per user");
      const endpoint = label("Requests per endpoint");
      const tenant = label("Requests per tenant");
      const dialog = page.getByRole("dialog");
      const review = button("Review settings");
      const shot = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-limits-" + name + ".png"),
          });
      };
      const show = async (id) => page.goto(origin + "/?view=environment#project=" + id);
      await show(session);
      await current.waitFor();
      assert.ok(await review.isDisabled());
      await current.fill("0");
      await endpoint.fill("55");
      await review.press("Enter");
      assert.equal(await dialog.count(), 0);
      assert.equal(await current.getAttribute("aria-invalid"), "true");
      assert.ok(await current.evaluate((input) => input === document.activeElement));
      await current.fill("15");
      assert.notEqual(await current.getAttribute("aria-invalid"), "true");
      assert.equal(await endpoint.inputValue(), "55");
      await tenant.fill("100");
      const box = current.locator("xpath=ancestor::section[1]");
      for (const width of [1440, 768, 320]) {
        await page.setViewportSize({ width, height: 810 });
        await page.evaluate(
          (px) => (document.documentElement.style.fontSize = px === 320 ? "200%" : ""),
          width,
        );
        await box.evaluate((section) => section.scrollIntoView({ block: "center" }));
        const measurements = await box.evaluate((section) => ({
          fits: [section, document.documentElement, document.querySelector("main")].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
          heights: [...section.querySelectorAll("input")].map(
            (input) => input.getBoundingClientRect().height,
          ),
        }));
        assert.ok(measurements.fits, "Request settings fit at " + width);
        assert.equal(new Set(measurements.heights).size, 1);
        await shot(String(width));
      }
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.setViewportSize({ width: 1440, height: 960 });
      await review.click();
      assert.match(await dialog.innerText(), /15 per minute/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await current.inputValue(), "15");
      assert.equal((await saved()).source, "available");
      let writes = 0;
      await page.route("**/settings", async (route) => {
        const data = route.request().postDataJSON();
        if (data.action !== "update") return route.continue();
        writes++;
        assert.deepEqual(data.requestLimits, { perUser: 15, perEndpoint: 55, perTenant: 100 });
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort();
      });
      await review.press("Enter");
      await button("Save settings").click();
      await button("Check status").waitFor();
      await page.reload();
      await button("Check status").click();
      await page.getByText("Settings saved", { exact: true }).waitFor();
      await page.unroute("**/settings");
      assert.equal(writes, 1);
      await page.reload();
      await current.waitFor();
      assert.equal(await endpoint.inputValue(), "55");
      const stateDir = fs
        .readdirSync(home)
        .map((name) => path.join(home, name))
        .find((dir) => fs.existsSync(path.join(dir, "settings.json")));
      const service = settings({
        root: path.join(root, "services/catalog"),
        stateDir,
        read: () => ({ design: { runtime, database: "sqlite", nodeDatabase: "sqlite" } }),
      });
      assert.deepEqual(JSON.parse(service.env().KIMEPOP_TRAFFIC_POLICY), {
        perUser: 15,
        perEndpoint: 55,
        perTenant: 100,
      });
      await current.fill("");
      await review.click();
      assert.match(await dialog.innerText(), /Remove.*15 per minute/);
      await button("Save settings").click();
      await page.getByText("Settings saved", { exact: true }).waitFor();
      assert.deepEqual((await saved()).limits, { perEndpoint: 55, perTenant: 100 });
      // A launch policy added outside the console conflicts with the saved
      // local settings. Removing the latter must leave the launch policy alone.
      const inherited = JSON.stringify({ perUser: 27 });
      process.env.KIMEPOP_TRAFFIC_POLICY = inherited;
      await page.reload();
      const remove = label("Remove local request limits");
      await remove.waitFor();
      assert.equal((await saved()).source, "conflict");
      assert.throws(() => service.env(), /Reconcile the launch policy/);
      await remove.check();
      await review.press("Enter");
      await dialog.getByText(/Remove.*55 per minute/).first().waitFor();
      assert.match(await dialog.innerText(), /Remove.*100 per minute/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await remove.isChecked());
      assert.equal((await saved()).source, "conflict");
      await review.click();
      await button("Save settings").click();
      await page.getByText("Settings saved", { exact: true }).waitFor();
      assert.deepEqual(await saved(), { source: "external", limits: {} });
      assert.equal(service.env().KIMEPOP_TRAFFIC_POLICY, inherited);
      assert.equal(await remove.count(), 0);
      delete process.env.KIMEPOP_TRAFFIC_POLICY;
      const other = await open("vendors");
      // A service session is bound at navigation time. Open the second
      // direct link in a fresh document, not as a fragment-only change.
      await page.goto("about:blank");
      await show(other);
      await current.waitFor();
      assert.equal(await endpoint.inputValue(), "");
      assert.equal((await saved(other)).source, "available");
      assert.deepEqual(errors, []);
    },
  );
}
