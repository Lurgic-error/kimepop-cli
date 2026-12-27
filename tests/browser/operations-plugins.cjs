const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { sign, generateKeyPairSync, createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
for (const runtime of ["go", "node", "go-binding"])
  test(
    runtime === "go-binding"
      ? "Go extension verification, toggle and binding apply the exact reviewed package"
      : runtime + " extension console uses typed effects and reviewed exact removal",
    { timeout: 190000 },
    async (t) => {
      const old = { ...process.env },
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-console-pins-")));
      t.after(() => {
        process.env = old;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const go = runtime.startsWith("go"),
        root = path.join(dir, "demo"),
        lock = path.join(root, ".kimepop/extensions.lock.json");
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const trusted = {
        publisher: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"),
      };
      process.env.KIMEPOP_EXTENSION_KEYS = JSON.stringify(trusted);
      process.env.KIMEPOP_GUI_HOME = path.join(dir, "state");
      const pin = (name, features) => {
        const version = "v1.0.0";
        const raw = Buffer.from(
          JSON.stringify({
            name,
            version,
            description: "Address fields",
            minimum: go ? "v0.4.0" : "v3.0.0",
            maximum: go ? "v1.0.0" : "v4.0.0",
            fragment: { fields: { region: "string" } },
            ...features,
          }),
        );
        const bundle = {
          manifest: raw.toString("base64"),
          key: "publisher",
          signature: sign(
            null,
            Buffer.concat([Buffer.from("kimepop-extension-v1\0"), raw]),
            privateKey,
          ).toString("base64"),
        };
        return { bundle, sha256: createHash("sha256").update(raw).digest("hex"), version };
      };
      run(dir, "new", "demo", "--db", "sqlite");
      run(root, "m", "ticket", "-f", "name:string!");
      if (go) {
        const pack = pin("places", {
          commands: { summary: "{{.Project}} {{range .Modules}}{{.}} {{end}}<img>" },
          tests: [{ command: "summary", project: "one", modules: ["two"], expected: "one two <img>" }],
        });
        const file = path.join(dir, "pack.json");
        fs.writeFileSync(file, JSON.stringify(pack.bundle));
        run(root, "add", file);
      } else {
        const expired = { expires: "1990-01-01T00:00:00Z" };
        fs.writeFileSync(
          lock,
          JSON.stringify({
            places: pin("places", expired),
            nearby: pin("nearby", expired),
            locator: pin("locator", { requires: { places: "v1.0.0" } }),
            live: pin("live", { fragment: { response: ["noStore"] } }),
          }),
        );
      }
      const initial = fs.readFileSync(lock);
      const host = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
      t.after(() => host.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" }),
        errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(16000);
      const btn = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => btn(name).click();
      const capture = async (label) => {
        assert.ok(
          await page.evaluate(
            () =>
              document.body.scrollWidth <= innerWidth &&
              Array.from(document.querySelectorAll("dialog[open],.ops-page")).every(
                (d) => d.scrollWidth <= d.clientWidth + 1,
              ),
          ),
        );
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "plugins-" + runtime + "-" + label + ".png"),
          });
      };
      const base = "http://127.0.0.1:" + host.address().port;
      await page.goto(base + "/");
      await click("Open project");
      await click("Choose folder…");
      await btn("Review changes").waitFor();
      const url = base + "/?view=plugins" + new URL(page.url()).hash;
      await page.goto(url);
      if (runtime === "go-binding") {
        const submitted = [];
        page.on("request", req => {
          if (req.url() !== base + "/operations" || req.method() !== "POST") return;
          const { action, id } = req.postDataJSON();
          if (["extensionTest", "bindBundle", "toggleBundle"].includes(action)) submitted.push({ id, action });
        });
        const file = path.join(process.env.KIMEPOP_GUI_HOME, createHash("sha256").update(root).digest("hex"), "operations.json");
        const receipt = async (action, n) => {
          for (let tick = 0; tick < 180; tick++) {
            if (submitted.length > n && fs.existsSync(file)) {
              const row = JSON.parse(fs.readFileSync(file)).runs.find(r => r.id === submitted[n].id);
              if (row && row.status !== "Running") {
                assert.equal(submitted[n].action, action);
                assert.equal(row.status, "Passed", "stored " + action + " receipt");
                return;
              }
            }
            await new Promise(resolve => setTimeout(resolve, 125));
          }
          assert.fail("No final receipt for " + action);
        };
        const current = () => JSON.parse(fs.readFileSync(lock)).places;
        const original = current();
        const spec = path.join(root, "internal/modules/ward/ward.spec.json");
        await click("Verify extensions");
        await click("Verify");
        await receipt("extensionTest", 0);
        await btn("Disable places").waitFor();
        await click("Disable places");
        await btn("Disable extension").waitFor();
        await page.keyboard.press("Escape");
        assert.deepEqual(fs.readFileSync(lock), initial);
        await click("Disable places");
        await click("Disable extension");
        await receipt("toggleBundle", 1);
        await click("Reopen project");
        await btn("Enable places").waitFor();
        assert.equal(current().disabled, true);
        assert.equal(current().sha256, original.sha256);
        assert.equal(await btn("Bind places").count(), 0);
        assert.equal(await btn("Use fields").count(), 0);
        await capture("disabled");
        await click("Enable places");
        await click("Enable extension");
        await receipt("toggleBundle", 2);
        await click("Reopen project");
        await btn("Bind places").waitFor();
        assert.deepEqual(current(), original);
        await btn("Bind places").press("Enter");
        const field = page.getByRole("textbox", { name: "New module name" });
        await field.fill("Bad Name");
        await click("Review binding");
        const validation = page.getByText(/Choose a new module name starting with/);
        await validation.waitFor();
        assert.equal(await field.inputValue(), "Bad Name");
        await field.fill("ward");
        assert.equal(await validation.isVisible(), false, "the stale error clears when its field changes");
        await click("Review binding");
        const review = page.getByRole("dialog", { name: "Create ward?" });
        await review.getByText("internal/modules/ward/ward.spec.json", { exact: true }).waitFor();
        await capture("binding");
        assert.equal(fs.existsSync(spec), false);
        await review.getByRole("button", { name: "Create module", exact: true }).click();
        await receipt("bindBundle", 3);
        await click("Reopen project");
        await btn("Disable places").waitFor();
        assert.ok(await btn("Disable places").isDisabled());
        assert.ok(await btn("Remove places").isDisabled());
        assert.deepEqual(JSON.parse(fs.readFileSync(spec)).imports, ["extension:places"]);
        assert.deepEqual(current(), original);
        assert.equal(submitted.length, 4);
        assert.equal(new Set(submitted.map(r => r.id)).size, 4);
        assert.deepEqual(errors, []);
        return;
      }
      if (go) {
        await btn("Use fields").waitFor({ timeout: 6000 });
        await capture("wide");
        await click("Details");
        await btn("Render summary").press("Enter");
        await page.getByText("demo ticket <img>", { exact: true }).waitFor();
        assert.equal(await page.locator("dialog img").count(), 0);
        await capture("output");
        await page.keyboard.press("Escape");
        await click("Use fields");
        await click("Copy fields");
        await page.locator('input[value="region"]').first().waitFor();
        await click("Review changes");
        await click("Apply changes");
        await btn("Done").waitFor({ timeout: 60000 });
        await click("Done");
        await page.goto(url);
        await btn("Remove places").waitFor();
      } else {
        await btn("Review recovery").waitFor({ timeout: 6000 });
        await capture("wide");
      }
      const request = go ? "Remove places" : "Review recovery";
      const confirm = go ? "Remove extension" : "Remove 3 extensions";
      for (const width of [768, 320]) {
        await page.setViewportSize({ width, height: width === 320 ? 450 : 780 });
        await page.emulateMedia({ colorScheme: "dark", forcedColors: width === 320 ? "active" : "none" });
        await page.evaluate(
          (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
          width,
        );
        await click(request);
        await btn(confirm).waitFor();
        const review = page.locator("dialog[open]").last();
        const text = await review.innerText();
        for (const name of go ? ["places"] : ["places", "nearby", "locator", "live"])
          assert.ok(text.includes(name));
        await btn(confirm).scrollIntoViewIfNeeded();
        await capture("review-" + width);
        await page.keyboard.press("Escape");
        await review.waitFor({ state: "hidden" });
        assert.ok(await btn(request).evaluate((e) => e === document.activeElement));
        assert.deepEqual(fs.readFileSync(lock), initial);
      }
      const sends = [],
        lookups = [];
      if (!go)
        await page.route("**/operations", async (route) => {
          const body = route.request().postDataJSON();
          if (body.action === "removeBundle") {
            sends.push(body.id);
            const result = await route.fetch();
            assert.ok(result.ok());
            return route.abort();
          }
          if (body.action === "lookup") lookups.push(body.id);
          return route.continue();
        });
      await click(request);
      await click(confirm);
      if (!go) {
        await page
          .getByText(/Outcome unknown/)
          .first()
          .waitFor();
        await click("Check status");
        await page.getByText(/The host received the previous operation/).waitFor();
        assert.equal(sends.length, 1);
        assert.ok(sends[0]);
        assert.deepEqual(lookups, sends);
      }
      await btn("Reopen project").waitFor({ timeout: 45000 });
      await click("Reopen project");
      if (go) {
        await page.getByText(/No signed extensions installed/).waitFor();
        assert.ok(
          fs
            .readFileSync(path.join(root, "internal/modules/ticket/ticket.spec.json"), "utf8")
            .includes("region"),
        );
        await page.setViewportSize({ width: 1440, height: 920 });
        await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
        await page.evaluate(() => (document.documentElement.style.fontSize = ""));
        await click("Install ledger");
        await page
          .locator("dialog")
          .last()
          .getByText(/internal\/addons\/ledger\//)
          .first()
          .waitFor();
        await click("Install package");
        await click("Reopen project");
        await click("Check ledger");
        await page.getByText("All bundled files match.", { exact: true }).waitFor();
        await capture("package");
        await page.keyboard.press("Escape");
        await click("Install adapters");
        const review = page.getByRole("dialog").last();
        for (const file of ["go.mod", "go.sum", "internal/addons/adapters/mongo.go"])
          await review.getByText(file, { exact: true }).waitFor();
        await review.getByRole("button", { name: "Install package" }).click();
        await click("Reopen project");
        await btn("Check adapters").waitFor();
        assert.match(fs.readFileSync(path.join(root, "go.mod"), "utf8"), /go\.mongodb\.org\/mongo-driver/);
      } else {
        await btn("Remove live").waitFor();
        assert.equal(await btn("Review recovery").count(), 0);
      }
      assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(lock))), go ? [] : ["live"]);
      assert.deepEqual(errors, []);
    },
  );
