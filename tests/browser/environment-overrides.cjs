const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const setup = require("../workspace-fixture.cjs");
const settings = require("../../gui/settings");

for (const runtime of ["node", "go"])
  test(
    runtime + " reviews removal of a private refresh override and recovers the inherited value",
    async (t) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-override-"));
      const old = { ...process.env };
      t.after(() => {
        process.env = old;
        fs.rmSync(home, { recursive: true, force: true });
      });
      const key = "JWT_REFRESH_SECRET";
      const inherited = randomBytes(40).toString("hex");
      const local = randomBytes(40).toString("hex");
      const replacement = randomBytes(40).toString("hex");
      const privateValues = [inherited, local, replacement];
      Object.assign(process.env, { KIMEPOP_GUI_HOME: home, [key]: inherited });
      const { origin, root, request, read } = await setup(t, runtime);
      const { session } = await request("/service", { name: "catalog", revision: (await read()).revision });
      const config = () => request("/settings", { action: "read" }, 200, session);
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const btn = (name) => page.getByRole("button", { name, exact: true }).first();
      const actor = page.getByLabel("Refresh secret", { exact: true });
      const remove = page.getByRole("checkbox", { name: "Remove refresh secret override", exact: true });
      const dialog = page.getByRole("dialog");
      const review = btn("Review settings");
      const shot = async (label) => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-override-" + label + ".png"),
          });
      };
      const redacted = async () => {
        const snapshot = JSON.stringify(await config());
        const exposed = await page.evaluate(
          () =>
            document.documentElement.innerText +
            JSON.stringify(localStorage) +
            JSON.stringify(sessionStorage),
        );
        for (const s of privateValues)
          assert.ok(!snapshot.includes(s) && !exposed.includes(s), "Secrets must stay private");
      };
      await page.goto(origin + "/?view=environment#project=" + session);
      await actor.waitFor();
      assert.equal(await remove.count(), 0);
      await actor.fill(local);
      await review.click();
      await redacted();
      await btn("Save settings").click();
      await page.getByText("Settings saved", { exact: true }).waitFor();
      const directory = fs
        .readdirSync(home)
        .map((n) => path.join(home, n))
        .find((dir) => fs.existsSync(path.join(dir, "settings.json")));
      const actual = settings({
        root: path.join(root, "services/catalog"),
        stateDir: directory,
        read: () => ({ design: { runtime, database: "sqlite", nodeDatabase: "sqlite" } }),
      });
      assert.ok(actual.env()[key] === local);
      assert.ok((await config()).overrides.includes(key));
      assert.equal(await actor.inputValue(), "");
      assert.ok(
        await remove.isVisible(),
        "An unbound local refresh override needs a reviewed removal control",
      );
      await remove.scrollIntoViewIfNeeded();
      await shot("stored");
      await actor.fill(replacement);
      assert.ok(await remove.isDisabled());
      await actor.fill("");
      assert.ok(await review.isDisabled());
      await remove.press("Space");
      assert.ok(await actor.isDisabled());
      await review.press("Enter");
      assert.match(await dialog.innerText(), /Refresh secret/);
      assert.match(await dialog.innerText(), /Remove local override/);
      await redacted();
      await page.keyboard.press("Escape");
      assert.ok(await remove.isChecked());
      assert.ok(actual.env()[key] === local);
      await btn("Console").click();
      await btn("Keep editing").click();
      assert.ok(await remove.isChecked());
      await review.click();
      await request(
        "/settings",
        {
          action: "update",
          confirmed: true,
          revision: (await config()).revision,
          values: { LOG_LEVEL: "warn" },
        },
        200,
        session,
      );
      await btn("Remove override").click();
      await dialog.getByText(/Settings changed/).waitFor();
      await btn("Cancel").click();
      assert.ok(await remove.isChecked());
      assert.ok(actual.env()[key] === local);
      await btn("Reset").press("Enter");
      await page
        .locator(".data-settings")
        .getByRole("button", { name: "Review settings", disabled: true })
        .waitFor();
      assert.ok(!(await remove.isChecked()));
      assert.ok(await actor.isEnabled());
      await page.setViewportSize({ width: 768, height: 620 });
      await page.emulateMedia({ colorScheme: "dark" });
      await remove.check();
      await remove.scrollIntoViewIfNeeded();
      await shot("draft");
      await page.setViewportSize({ width: 320, height: 480 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      assert.ok(await remove.isChecked());
      await remove.scrollIntoViewIfNeeded();
      await shot("narrow");
      const fit = async (group) => {
        const sizes = await group.evaluateAll((nodes) =>
          nodes.map((el) => [el.getBoundingClientRect().height, el.scrollWidth <= el.clientWidth + 1]),
        );
        assert.equal(sizes.length, 2);
        assert.equal(sizes[0][0], sizes[1][0]);
        assert.ok(sizes.every(([, fits]) => fits));
      };
      await fit(page.locator(".data-settings section").first().locator("header .data-actions button"));
      await review.click();
      await btn("Remove override").scrollIntoViewIfNeeded();
      await fit(dialog.locator("footer button"));
      await shot("review");
      await btn("Cancel").click();
      assert.ok(await remove.isChecked());
      await review.click();
      let writes = 0;
      await page.route("**/settings", async (route) => {
        const data = route.request().postDataJSON();
        if (data.action !== "update") return route.continue();
        writes++;
        assert.ok(JSON.stringify(data.values) === JSON.stringify({ [key]: "" }) && data.confirmed === true);
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        return route.abort();
      });
      await btn("Remove override").press("Enter");
      await btn("Check status").waitFor();
      assert.equal(writes, 1);
      await redacted();
      await page.reload();
      await btn("Check status").click();
      await page.getByText("Settings saved", { exact: true }).waitFor();
      assert.equal(writes, 1);
      assert.equal(await remove.count(), 0);
      assert.equal(await actor.inputValue(), "");
      assert.ok(!(await config()).overrides.includes(key));
      assert.ok(actual.env()[key] === inherited);
      assert.equal(actual.env().LOG_LEVEL, "warn");
      assert.ok(!fs.readFileSync(path.join(directory, "settings.json"), "utf8").includes(local));
      await redacted();
      await page.reload();
      await actor.waitFor();
      assert.equal(await remove.count(), 0);
      assert.deepEqual(errors, []);
    },
  );
