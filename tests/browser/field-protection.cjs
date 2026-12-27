const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");
const settings = require("../../gui/settings");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " field protection survives confirmation, reload and service switch",
    { timeout: 120000 },
    async (t) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-protected-config-"));
      const previous = process.env;
      process.env = { ...previous, KIMEPOP_GUI_HOME: home };
      for (const k of Object.keys(process.env)) if (/^KIMEPOP_(FIELD_|VAULT_)/.test(k)) delete process.env[k];
      t.after(() => {
        process.env = previous;
        fs.rmSync(home, { recursive: true, force: true });
      });
      const { root, request, origin, read } = await setup(t, runtime, undefined, {
        productFields: "name:string!,memo:encrypted",
      });
      const open = async (name) =>
        (await request("/service", { name, revision: (await read()).revision })).session;
      const session = await open("catalog");
      const current = () => request("/settings", { action: "read" }, 200, session);
      assert.equal((await current()).fieldProtection, "required");
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
        reducedMotion: "reduce",
        colorScheme: runtime === "go" ? "dark" : "light",
      });
      page.setDefaultTimeout(10000);
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const field = page.getByLabel("Field encryption key", { exact: true });
      const dialog = page.getByRole("dialog");
      const problems = [];
      page.on("pageerror", (e) => problems.push(e.name));
      const show = async (s) => page.goto(origin + "/?view=environment#project=" + s);
      const shot = async (label) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-field-key-" + label + ".png"),
          });
      };
      const setupPage = async (id) => {
        await page.goto(origin + "/?view=setup#project=" + id);
        await page.locator(".setup-list").waitFor();
      };
      const fieldStep = page.locator(".setup-list").getByRole("button", { name: /Field encryption key/ });
      await setupPage(session);
      assert.equal(await fieldStep.count(), 1);
      assert.match(await fieldStep.innerText(), /Required/);
      assert.equal(await fieldStep.getAttribute("data-state"), null);
      await fieldStep.press("Enter");
      await button("Review settings").waitFor();
      assert.equal(await field.count(), 1);
      assert.equal(await field.getAttribute("type"), "password");
      await field.fill("too-short");
      await button("Review settings").click();
      await page
        .getByText("Enter a standard Base64 key containing exactly 32 bytes.", { exact: true })
        .waitFor();
      assert.equal(await dialog.count(), 0);
      assert.ok(
        await field.evaluate(
          (el) => document.activeElement === el && el.getAttribute("aria-invalid") === "true",
        ),
      );
      await field.fill("");
      const generate = button("Generate field encryption key");
      for (const width of [1440, 768, 320]) {
        await page.setViewportSize({ width, height: 820 });
        await page.evaluate(
          (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
          width,
        );
        await field.scrollIntoViewIfNeeded();
        const metrics = await field.evaluate((el) => {
          const r = el.getBoundingClientRect(),
            b = el.parentElement.querySelector("button").getBoundingClientRect();
          return {
            within:
              r.left >= 0 &&
              b.right <= innerWidth + 1 &&
              document.documentElement.scrollWidth <= innerWidth + 1,
            matching: Math.abs(r.height - b.height) <= 1,
            unique: [...document.querySelectorAll("[id]")].filter((x) => x.id === el.id).length,
          };
        });
        assert.deepEqual(metrics, { within: true, matching: true, unique: 1 });
        await shot("edit-" + width);
      }
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.setViewportSize({ width: 1440, height: 960 });
      await generate.press("Enter");
      const secret = await field.inputValue();
      assert.ok(
        Buffer.from(secret, "base64").length === 32 &&
          Buffer.from(secret, "base64").toString("base64") === secret,
      );
      assert.ok((await field.getAttribute("aria-invalid")) !== "true");
      const privateCheck = async () => {
        const rendered = await page.evaluate(
          () =>
            document.body.innerText +
            JSON.stringify(localStorage) +
            JSON.stringify(sessionStorage) +
            location.href,
        );
        assert.ok(
          !rendered.includes(secret) && !JSON.stringify(await current()).includes(secret),
          "Key must not be exposed",
        );
      };
      await button("Review settings").click();
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /Field encryption key/);
      await privateCheck();
      await page.keyboard.press("Escape");
      assert.ok((await field.inputValue()) === secret);
      assert.equal((await current()).fieldProtection, "required");
      await button("Review settings").press("Enter");
      // Simulate loss of the reply only after the real update endpoint commits.
      let writes = 0;
      await page.route("**/settings", async (route) => {
        if (route.request().postDataJSON().action !== "update") return route.continue();
        writes++;
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        assert.ok(!(await response.text()).includes(secret));
        await route.abort();
      });
      await button("Save settings").click();
      await button("Check status").waitFor();
      await privateCheck();
      await shot("unknown");
      await page.reload();
      await button("Check status").click();
      await page.getByText("Settings saved", { exact: true }).waitFor();
      assert.equal(writes, 1);
      await privateCheck();
      await page.reload();
      await field.waitFor();
      assert.equal(await field.inputValue(), "");
      assert.ok(await field.evaluate((el) => el.readOnly));
      assert.equal(await generate.count(), 0);
      assert.equal((await current()).fieldProtection, "configured");
      const dir = fs
        .readdirSync(home)
        .map((n) => path.join(home, n))
        .find((p) => fs.existsSync(path.join(p, "settings.json")));
      const env = settings({
        root: path.join(root, "services/catalog"),
        stateDir: dir,
        read: () => ({ design: { name: "catalog", runtime, database: "sqlite", nodeDatabase: "sqlite" } }),
      }).env();
      assert.ok(env.KIMEPOP_FIELD_KEY === secret);
      await field.scrollIntoViewIfNeeded();
      await shot("stored");
      await setupPage(session);
      assert.equal(await fieldStep.getAttribute("data-state"), "ready");
      assert.match(await fieldStep.innerText(), /Configured/);
      await privateCheck();
      await shot("setup");
      const vendor = await open("vendors");
      await page.goto("about:blank");
      await setupPage(vendor);
      assert.equal(await fieldStep.count(), 0);
      await show(vendor);
      await button("Review settings").waitFor();
      assert.equal(await field.count(), 0);
      const other = await request("/settings", { action: "read" }, 200, vendor);
      assert.ok(!other.secrets.includes("KIMEPOP_FIELD_KEY") && !JSON.stringify(other).includes(secret));
      assert.deepEqual(problems, []);
    },
  );
}
