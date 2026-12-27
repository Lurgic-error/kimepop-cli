// Real project selection and strict runs. Preloaded numeric rows exercise
// rendering and sort order without starting the race detector in every browser.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const engine = process.env.KP_BROWSER || "chromium";
const browserType = require("playwright")[engine];

for (const go of [false, true])
  test(
    (go ? "Go" : "Node.js") + " console checks are explicit, keyboard accessible and scoped to their runtime",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1",
      timeout: 160000,
    },
    async (t) => {
      const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-browser-checks-")));
      const root = path.join(temp, "demo");
      const old = process.env;
      process.env = {
        ...old,
        KIMEPOP_GUI_HOME: path.join(temp, "state"),
        NODE_ENV: "test",
        APP_ENV: "development",
        AUTH_MODE: "dev",
        DATABASE_URL: path.join(temp, "demo.db"),
        DB_DRIVER: "sqlite",
        LOG_LEVEL: "silent",
      };
      t.after(() => {
        process.env = old;
        fs.rmSync(temp, { recursive: true, force: true });
      });
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
      for (const args of [
        ["new", "demo", "--db", "sqlite"],
        ["m", "product", "-f", "name:string!"],
      ])
        assert.equal(
          spawnSync(cli[0], [...cli.slice(1), ...args], {
            cwd: args[0] === "new" ? temp : root,
            timeout: 50000,
          }).status,
          0,
        );
      if (go) {
        const stateDir = path.join(
          process.env.KIMEPOP_GUI_HOME,
          createHash("sha256").update(root).digest("hex"),
        );
        fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(
          path.join(stateDir, "operations.json"),
          JSON.stringify({
            version: 1,
            files: [],
            events: [],
            inbox: [],
            receipts: [],
            plugins: [],
            schedules: [],
            storage: { types: [] },
            releases: [],
            runs: [
              {
                kind: "benchmark",
                id: randomUUID(),
                revision: "example",
                status: "Passed",
                title: "Go benchmarks",
                started: Date.now() - 140000,
                finished: Date.now() - 131000,
                benchmarks: {
                  total: 2,
                  rows: [
                    { iterations: 10, ns: 0.5, bytes: 0, allocations: 0 },
                    { iterations: 20, ns: 0.08, bytes: 12, allocations: 1 },
                  ],
                },
              },
              {
                kind: "verify",
                id: randomUUID(),
                revision: "example",
                status: "Failed",
                title: "Go verification",
                started: Date.now() - 380000,
                finished: Date.now() - 214000,
                checks: [
                  { name: "Project diagnostics", status: "Passed" },
                  { name: "Module integrity", status: "Passed" },
                  { name: "Static analysis", status: "Failed" },
                  { name: "Race tests", status: "Not run" },
                  { name: "Build", status: "Not run" },
                ],
              },
            ],
          }),
        );
      }
      const app = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
      t.after(() => app.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 930 },
        reducedMotion: "reduce",
        colorScheme: "light",
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.setDefaultTimeout(18000);
      const base = "http://127.0.0.1:" + app.address().port;
      const button = (name) => page.getByRole("button", { name, exact: true }).last();
      const focus = (locator) => locator.evaluate((el) => el === document.activeElement);
      const shot = async (label) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, (go ? "go" : "node") + "-" + label + ".png"),
          });
      };
      const fits = async () => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        assert.equal(
          await page
            .locator(".ops-page .ops-item button:visible, dialog[open] button:visible")
            .evaluateAll((items) => items.some((e) => e.scrollWidth > e.clientWidth + 2)),
          false,
        );
      };
      await page.goto(base);
      await button("Open project").click();
      await button("Choose folder…").click();
      await button("Review changes").waitFor();
      await page.goto(base + "/?view=tests" + new URL(page.url()).hash);
      await button("Run tests").waitFor();
      await shot("tests-1440-light");
      assert.ok(await button("Diagnostics").isVisible());
      const strict = button("Run strict check");
      assert.ok(await strict.isVisible());
      const verify = button("Verify project"),
        bench = button("Run benchmarks");
      assert.equal(await verify.isVisible(), go);
      assert.equal(await bench.isVisible(), go);
      const buttons = [button("Diagnostics"), button("Run tests"), strict, ...(go ? [verify, bench] : [])];
      assert.equal(new Set(await Promise.all(buttons.map((b) => b.evaluate((e) => e.clientHeight)))).size, 1);
      await fits();
      await strict.focus();
      await page.keyboard.press("Enter");
      const dialog = page.locator("dialog[open]").last();
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /demo/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await focus(strict));
      for (const action of [button("Diagnostics"), button("Run tests"), ...(go ? [verify, bench] : [])]) {
        await action.click();
        assert.match(await dialog.innerText(), /demo/);
        if (action === verify || action === bench) assert.match(await dialog.innerText(), /local code/);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert.ok(await focus(action));
      }
      await page.setViewportSize({ width: 768, height: 890 });
      await page.emulateMedia({ colorScheme: "dark" });
      await fits();
      await shot("tests-768-dark");
      const interrupt = !go && engine === "chromium";
      let attempts = 0;
      await page.route("**/operations", async (route) => {
        const d = route.request().postDataJSON();
        if (d?.action === "run" && d.task === "doctorStrict") {
          attempts++;
          if (interrupt && attempts === 1) {
            await route.fetch();
            return route.abort();
          }
        }
        return route.continue();
      });
      await strict.click();
      await button("Run check").click();
      if (interrupt) {
        await button("Check status").waitFor();
        await shot("strict-interrupted-768-dark");
        const lookup = page.waitForRequest(
          (req) => req.url().endsWith("/operations") && req.postDataJSON()?.action === "lookup",
        );
        await button("Check status").click();
        await lookup;
        await page.reload();
      }
      const strictRun = button("Strict diagnostics");
      await page
        .locator("tr")
        .filter({ hasText: /Strict diagnostics/ })
        .getByText("Failed", { exact: true })
        .waitFor({ timeout: 50000 });
      const filter = page.getByLabel("Filter runs");
      await filter.fill("Strict");
      await button("Task").click();
      await strictRun.focus();
      await page.keyboard.press("Enter");
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /unfinished/);
      await shot("strict-failure-768-dark");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await focus(strictRun));
      assert.equal(await filter.inputValue(), "Strict");
      await button("Clear filter").click();
      await page.reload();
      await strictRun.waitFor();
      assert.equal(attempts, 1);
      assert.equal(
        await page
          .locator("tr")
          .filter({ hasText: /Strict diagnostics/ })
          .count(),
        1,
      );
      if (go) {
        await button("Go verification").click();
        assert.match(await dialog.innerText(), /Static analysis/);
        assert.equal(await dialog.getByText("Not run", { exact: true }).count(), 2);
        await shot("verification-sample-768-dark");
        assert.ok(
          await dialog
            .locator(".ops-list")
            .evaluate(
              (node) => Math.abs(node.getBoundingClientRect().width - node.closest("dialog").clientWidth) <= 1,
            ),
          "verification dividers reach the drawer edges",
        );
        await page.keyboard.press("Escape");
      }
      await page.setViewportSize({ width: 320, height: 820 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await strict.scrollIntoViewIfNeeded();
      await fits();
      await shot("tests-320-enlarged");
      if (go) {
        await button("Go benchmarks").click();
        const table = dialog.getByRole("table", { name: "Benchmark measurements" });
        await table.waitFor();
        await button("ns/op").click();
        assert.equal(await table.locator("th[aria-sort=ascending]").count(), 1);
        assert.match(await table.locator("tbody tr").first().innerText(), /0\.08/);
        await button("ns/op").click();
        assert.match(await table.locator("tbody tr").first().innerText(), /0\.5/);
        await table.locator("tbody tr").first().scrollIntoViewIfNeeded();
        assert.equal(await table.evaluate((t) => t.scrollWidth <= t.clientWidth + 2), true);
        await fits();
        await shot("benchmark-sample-320-enlarged");
        await page.keyboard.press("Escape");
      }
      if (engine === "chromium") {
        await page.emulateMedia({ forcedColors: "active" });
        await strict.scrollIntoViewIfNeeded();
        await strict.click();
        await dialog.waitFor();
        await fits();
        await shot("confirm-320-forced");
        await page.keyboard.press("Escape");
      }
      if (go) {
        await page.setViewportSize({ width: 1440, height: 930 });
        await page.evaluate(() => (document.documentElement.style.fontSize = ""));
        assert.equal(
          new Set(await Promise.all([strict, verify, bench].map((b) => b.evaluate((e) => e.clientWidth)))).size,
          1,
        );
      }
      assert.deepEqual(errors, []);
    },
  );
