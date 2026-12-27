const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const crypto = require("node:crypto"),
  jwt = require("jsonwebtoken");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const gui = require("../../gui/server");

for (const runtime of ["go", "node"])
  test(
    runtime + " reports preserve the authorized scope from dashboard to grouped CSV",
    { timeout: 220000 },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-reports-"));
      const root = path.join(dir, "inventory"),
        before = process.env;
      const cli =
        runtime === "go"
          ? [process.env.KIMEPOP_GO || "kimepop-go"]
          : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      const secret = crypto.randomBytes(40).toString("hex"),
        issuer = "urn:test:pricing",
        audience = "urn:test:catalog";
      const token = (userId = "reporter", permissions = ["product:read"]) =>
        jwt.sign({ userId, permissions }, secret, { issuer, audience, expiresIn: 300 });
      process.env = {
        ...before,
        KIMEPOP_GUI_HOME: path.join(dir, "state"),
        DATABASE_URL: path.join(dir, "fixture.db"),
        DB_DRIVER: "sqlite",
        AUTH_MODE: "jwt",
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        JWT_SECRET: secret,
        JWT_ISSUER: issuer,
        JWT_AUDIENCE: audience,
      };
      let server, browser;
      t.after(async () => {
        await browser?.close();
        server?.close();
        process.env = before;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      run(dir, "new", "inventory", "--db", "sqlite");
      run(root, "m", "product", "-f", "name:string!,tier:enum(gold,silver)!", "--statuses", "draft,live");
      if (runtime === "go") {
        run(root, "migrate", "create", "baseline");
        run(root, "migrate", "apply");
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      server = await gui({ port: "0", chooseFolder: async () => root });
      browser = await chromium.launch();
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
      const main = page.locator("#editor");
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(10000);
      const btn = (n) => page.getByRole("button", { name: n, exact: true }).first(),
        click = (n) => btn(n).click();
      await page.goto("http://127.0.0.1:" + server.address().port + "/");
      await click("Open project");
      await click("Choose folder…");
      await btn("Review changes").waitFor();
      const post = async (data, url = "/admin", expect = 200) => {
        const result = await page.evaluate(
          async ({ data, url }) => {
            const headers = {
              "Content-Type": "application/json",
              "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
            };
            const { revision } = await (
              await fetch("/project", { method: "POST", headers, body: "{}" })
            ).json();
            const response = await fetch(url, {
              method: "POST",
              headers,
              body: JSON.stringify({ revision, id: crypto.randomUUID(), confirmed: true, ...data }),
            });
            return { status: response.status, body: await response.text() };
          },
          { data, url },
        );
        assert.equal(result.status, expect, result.status === 422 ? result.body : "Unexpected HTTP response");
        return expect === 200 ? JSON.parse(result.body) : null;
      };
      await post({ action: "start" }, "/operations");
      let host;
      for (let i = 0; i < 180; i++) {
        const state = await post({ action: "status" }, "/operations");
        if (state.server.status === "Running") {
          host = state.server.origin;
          break;
        }
        await page.waitForTimeout(500);
      }
      assert.ok(host);
      async function create(tier, index) {
        const response = await fetch(host + "/api/v1/products", {
          method: "POST",
          headers: {
            authorization: "Bearer " + token("writer", ["product:create"]),
            "content-type": "application/json",
          },
          body: JSON.stringify({ name: "Internal note " + index, tier }),
        });
        assert.equal(response.status, 201);
      }
      const login = async (jwt) => {
        await post({ action: "bearer", token: jwt });
        return (await post({ action: "describe" })).archiveScope;
      };
      let scope = await login(token());
      const report = (operation, options = {}, status = 200) =>
        post(
          { action: "report", archiveScope: scope, module: "product", operation, ...options },
          "/admin",
          status,
        );
      for (let i = 0; i < 3; i++) await create(i ? "gold" : "silver", i);
      const initial = await report("list");
      assert.equal(initial.active, 3);
      assert.deepEqual(Object.keys(initial.groups), ["month", "status", "tier"]);
      const rejected = await login(token("denied", []));
      await report("list", {}, 422);
      scope = rejected;
      await report("list", {}, 422);
      scope = await login(token());
      await click("Console");
      await page.locator('[data-view="reports"]').first().click();
      await click("New report");
      const modal = page.getByRole("dialog", { name: "New report" });
      await modal.getByLabel("Report name").fill("Product tiers");
      const pick = async (label, name) => {
        const control = page.getByRole("button", { name: new RegExp("^" + label + " ·") }).first();
        await control.click();
        await page.getByRole("option", { name, exact: true }).click();
      };
      const dimension = modal.getByRole("button", { name: /^Group by ·/ });
      await dimension.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      assert.equal(await dimension.getAttribute("aria-label"), "Group by · tier (enum)");
      assert.ok(await dimension.evaluate((node) => node === document.activeElement));
      await page.keyboard.press("Escape");
      await page
        .getByRole("dialog", { name: "Unsaved changes" })
        .getByRole("button", { name: "Cancel" })
        .click();
      assert.equal(await modal.getByLabel("Report name").inputValue(), "Product tiers");
      await modal.getByLabel("From (UTC)").fill("2025-02-29");
      await click("Save report");
      await modal.getByRole("alert").filter({ hasText: "real dates" }).waitFor();
      await modal.getByLabel("From (UTC)").fill("2020-01-01");
      await click("Save report");
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
      await btn("Export report").waitFor();
      const saved = await report("list");
      assert.equal(saved.reports.length, 1);
      const reportId = saved.reports[0].id;
      const grouped = await report("run", { reportId });
      assert.deepEqual(grouped.groups, [
        { label: "gold", count: 2 },
        { label: "silver", count: 1 },
      ]);
      assert.doesNotMatch(JSON.stringify(grouped), /Internal note|productId/);
      for (const [width, colorScheme, scale] of [
        [1440, "light", 1],
        [768, "dark", 1],
        [320, "dark", 2],
      ]) {
        await page.setViewportSize({ width, height: 960 });
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await page.evaluate((scale) => (document.documentElement.style.fontSize = scale * 100 + "%"), scale);
        await btn("Export report").waitFor();
        await main.evaluate((el) => el.scrollTo(0, 0));
        await page.locator("#notice:empty").waitFor({ state: "attached" });
        const sizes = await page
          .locator(".adm-report-select > button")
          .evaluateAll((buttons) => buttons.map((b) => ({ h: b.offsetHeight, y: b.offsetTop })));
        assert.equal(sizes.length, 3);
        for (const { y, h } of sizes) assert.ok(sizes.every((b) => b.y !== y || b.h === h));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        assert.ok(await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-" + width + ".png"),
            fullPage: true,
          });
      }
      await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
      await click("Edit report");
      const editor = page.getByRole("dialog", { name: "Edit report" });
      await editor.getByLabel("To (UTC)").focus();
      assert.equal(await editor.getByLabel("Report name").inputValue(), "Product tiers");
      assert.equal(await editor.evaluate((d) => d.scrollWidth > d.clientWidth + 1), false);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-forced.png") });
      await page.keyboard.press("Escape");
      await editor.waitFor({ state: "hidden" });
      await page.emulateMedia({ forcedColors: "none", colorScheme: "dark", reducedMotion: "reduce" });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.reload();
      await btn("Export report").waitFor();
      // Unknown write after service commits. Recover the receipt on reload.
      let intercept;
      await page.route("**/admin", async (r) => {
        const payload = r.request().postDataJSON();
        if (payload?.action === "report" && intercept && payload.operation === intercept.operation) {
          const respond = intercept.respond;
          intercept = null;
          return respond(r);
        }
        return r.continue();
      });
      intercept = {
        operation: "save",
        respond: async (r) => {
          await r.fetch();
          await r.abort("failed");
        },
      };
      await click("New report");
      await modal.getByLabel("Report name").fill("Monthly trend");
      await click("Save report");
      await btn("Check status").waitFor();
      await page.reload();
      await click("Check status");
      await btn("Export report").waitFor();
      const trend = (await report("list")).reports.find((r) => r.definition.name === "Monthly trend");
      assert.ok(trend);
      assert.equal(new URL(page.url()).searchParams.get("report"), trend.id);
      const trendResult = await report("run", { reportId: trend.id });
      assert.equal(trendResult.groups[0].count, 3);
      assert.match(trendResult.groups[0].label, /^[0-9]{4}-[0-9]{2}$/);
      await click("Edit report");
      await pick("Group by", "Workflow status");
      await pick("Workflow status", "draft");
      await click("Save report");
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
      await btn("Export report").waitFor();
      const status = await report("run", { reportId: trend.id });
      assert.deepEqual(status.groups, [{ label: "draft", count: 3 }]);
      await pick("Saved report", "product · Product tiers");
      await btn("Export report").waitFor();
      const hold = () => {
        let complete;
        const held = new Promise((r) => (complete = r));
        let done;
        const released = new Promise((r) => (done = r));
        intercept = {
          operation: "export",
          respond: async (r) => {
            const response = await r.fetch();
            await held;
            await r.fulfill({ response });
            done();
          },
        };
        return async () => {
          complete();
          await released;
        };
      };
      const files = [];
      page.on("download", (download) => files.push(download));
      let release = hold();
      await click("Export report");
      await click("Hide export");
      await pick("Saved report", "product · Monthly trend");
      await click("Show export");
      await click("Cancel export");
      await release();
      await page.getByText("Export cancelled. No download was started.", { exact: true }).waitFor();
      await click("Dismiss");
      assert.equal(files.length, 0);
      await pick("Saved report", "product · Product tiers");
      release = hold();
      const downloaded = page.waitForEvent("download");
      await click("Export report");
      await click("Hide export");
      await pick("Saved report", "product · Monthly trend");
      await release();
      const csv = fs.readFileSync(await (await downloaded).path(), "utf8");
      assert.match(
        csv,
        /product,active,,2020-01-01,,tier,gold,2\r\nproduct,active,,2020-01-01,,tier,silver,1\r\n/,
      );
      assert.doesNotMatch(csv, /Internal note|productId/);
      require("../../scripts/acceptance/control-receipt.cjs").confirm("report-csv");
      await click("Dismiss");
      await click("Delete report");
      await click("Delete 1 report");
      await btn("Saved report · product · Product tiers").waitFor();
      await btn("Export report").waitFor();
      intercept = { operation: "export", respond: (r) => r.abort("failed") };
      await click("Export report");
      await btn("Retry export").waitFor();
      const retry = page.waitForEvent("download");
      await click("Retry export");
      assert.equal(fs.readFileSync(await (await retry).path(), "utf8"), csv);
      await click("Dismiss");
      assert.equal(files.length, 2);
      // Count downloads preserve the original module selection and recheck permissions.
      const summarySelector = page.getByLabel("Search By module");
      await summarySelector.fill("product");
      await click("Module");
      const top = await main.evaluate((el) => {
        el.scrollTo(0, el.scrollHeight);
        return el.scrollTop;
      });
      assert.ok(top > 0);
      assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-report-before.png") });
      await page.keyboard.press("Control+k");
      await page.getByLabel("Search tools").fill("Project console");
      await page.keyboard.press("Enter");
      await page.locator('[data-view="reports"]').first().waitFor();
      await page.goBack();
      await btn("Export report").waitFor();
      assert.equal(await summarySelector.inputValue(), "product");
      assert.equal(await page.locator("th[aria-sort]").getAttribute("aria-sort"), "ascending");
      assert.equal(new URL(page.url()).searchParams.get("report"), reportId);
      await page
        .waitForFunction((top) => Math.abs(document.querySelector("#editor").scrollTop - top) < 2, top, {
          timeout: 3000,
        })
        .catch(async () => {
          assert.fail(
            JSON.stringify(
              await main.evaluate(
                (el, top) => ({
                  target: top,
                  stored: history.state.top,
                  current: el.scrollTop,
                  max: el.scrollHeight - el.clientHeight,
                }),
                top,
              ),
            ),
          );
        });
      assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-report-returned.png") });
      let finish;
      const holdList = new Promise((resolve) => (finish = resolve));
      intercept = {
        operation: "list",
        respond: async (r) => {
          const response = await r.fetch();
          await holdList;
          await r.fulfill({ response });
        },
      };
      const rendered = page.waitForEvent("download");
      await click("Export counts");
      await click("Hide export");
      await summarySelector.fill("missing");
      await page.getByText("No readable collections match your search.").waitFor();
      finish();
      assert.match(fs.readFileSync(await (await rendered).path(), "utf8"), /product,3,0,3/);
      await click("Dismiss");
      await summarySelector.fill("");
      await create("silver", 3);
      await click("Export counts");
      await page.getByRole("alert").filter({ hasText: "changed" }).waitFor();
      await click("Dismiss");
      await report("export", { reportId, snapshot: grouped.snapshot }, 422);
      await click("Export report");
      await page.getByRole("alert").filter({ hasText: "changed" }).waitFor();
      await click("Dismiss");
      assert.equal(files.length, 3);
      const valid = new URL(page.url());
      const ambiguous = new URL(valid);
      ambiguous.searchParams.append("report", reportId);
      await page.goto(ambiguous.href);
      await page.getByText("Report unavailable for this account.", { exact: true }).waitFor();
      assert.equal(await btn("Delete report").count(), 0);
      await page.goto(valid.href);
      await btn("Export report").waitFor();
      for (let i = 4; i < 51; i++) await create("gold", i);
      const expanded = await report("run", { reportId });
      assert.deepEqual(expanded.groups, [
        { label: "gold", count: 49 },
        { label: "silver", count: 2 },
      ]);
      const expandedCSV = await report("export", { reportId, snapshot: expanded.snapshot });
      assert.match(expandedCSV.csv, /tier,gold,49/);
      scope = await login(token("other"));
      assert.equal((await report("list")).reports.length, 0);
      scope = await login(token());
      await page.reload();
      await btn("Export report").waitFor();
      await click("Delete report");
      await click("Delete 1 report");
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
      await page.getByText("No saved reports yet.", { exact: true }).waitFor();
      assert.equal((await report("list")).reports.length, 0);
      await post({ action: "stop" }, "/operations");
      assert.deepEqual(errors, []);
    },
  );
