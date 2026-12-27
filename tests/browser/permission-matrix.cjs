const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { matrixFixture, go } = require("../fixtures/permission-matrix.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime +
      " offline role matrix is searchable, scoped to the selected service and separate from live access",
    {
      skip: runtime === "go" && !go,
      timeout: 240000,
    },
    async (t) => {
      const f = matrixFixture(t, runtime);
      const gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => f.root });
      f.cleanup.push(() => gui.close());
      const browser = await browserType.launch();
      f.cleanup.push(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(25000);
      const axe = process.env.KP_AXE;
      if (axe) await page.addInitScript({ path: axe });
      const origin = "http://127.0.0.1:" + gui.address().port;
      const errors = [],
        sent = [];
      page.on("pageerror", (error) => errors.push(error.name));
      page.on("request", (req) => {
        const url = new URL(req.url());
        if (url.origin !== origin) errors.push("nonlocal");
        if (url.pathname !== "/admin") return;
        const { action, archiveScope, revision, ...extras } = req.postDataJSON();
        if (action === "permissionMatrix") {
          if (!archiveScope || !revision || Object.keys(extras).length) errors.push("matrix inputs");
          sent.push(action);
        } else if (!["describe", "activity", "status"].includes(action)) errors.push("unexpected operation");
      });
      const shot = async (key) => {
        if (f.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(f.env.KP_EVIDENCE, runtime + "-" + browserType.name() + "-" + key + ".png"),
          });
      };
      const b = (name, parent = page) => parent.getByRole("button", { name, exact: true }).first();
      const launch = b("Permission matrix");
      const drawer = page.getByRole("dialog", { name: "Permission matrix", exact: true });
      const filter = drawer.getByLabel("Search Route grants", { exact: true });
      const routes = page.getByLabel("Search Generated routes");
      await page.goto(origin);
      await page.locator("#startup").waitFor({ state: "hidden", timeout: 30000 });
      await b("Open project").click();
      await b("Choose folder…").click();
      await b("Review changes").waitFor();
      const docs = origin + "/?view=docs" + new URL(page.url()).hash;
      await page.goto(docs);
      await routes.fill("claims");
      if (!(await launch.count())) await shot("before");
      assert.equal(await launch.count(), 1, "API documentation includes the offline permissions matrix");
      await launch.press("Enter");
      await filter.waitFor();
      assert.ok(await filter.evaluate((n) => document.activeElement === n));
      assert.match(await drawer.innerText(), /No local seed roles/);
      assert.equal(await drawer.locator('td[data-label="Role"]').count(), 0);
      assert.ok(
        (await drawer.locator('td[data-label="Route grant"]').allTextContents()).every(
          (v) => v === "Unassigned",
        ),
      );
      await shot("unassigned");
      const close = async () => {
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "detached" });
        assert.ok(await launch.evaluate((n) => document.activeElement === n));
        assert.equal(page.url(), docs);
        assert.equal(await routes.inputValue(), "claims");
      };
      await close();
      f.addIAM();
      f.customize();
      await page.reload();
      await routes.fill("claims");
      await launch.click();
      await filter.waitFor();
      const content = await drawer.innerText();
      assert.ok(content.includes(f.relative));
      assert.match(content, /file order/);
      assert.match(content, /live|account/i);
      assert.doesNotMatch(content, /private reader|private role|query only|merged grants|administrator copy/);
      assert.equal(
        await drawer
          .locator(".adm-filter + .adm-actions")
          .evaluate(
            (group) => new Set([...group.querySelectorAll("button")].map((item) => item.offsetHeight)).size,
          ),
        1,
      );
      await b("Next page", drawer).click();
      await b("Previous page", drawer).click();
      await filter.fill("no-such-saved-role");
      await drawer
        .getByText(/matching|match/i)
        .first()
        .waitFor();
      assert.equal(await drawer.locator("tbody tr").count(), 0);
      await filter.fill("stock:query");
      const rows = drawer.locator("tbody tr");
      assert.equal(await rows.count(), 5);
      assert.ok(
        (await drawer.locator('td[data-label="Required grants"]').allTextContents()).every(
          (v) => v === "stock:query + inventory:read",
        ),
      );
      const values = drawer.locator('td[data-label="Route grant"]');
      assert.deepEqual(await values.allTextContents(), ["Allow", "Deny", "Deny", "Allow", "Deny"]);
      await b("Route grant", drawer).press("Enter");
      assert.equal(await drawer.locator('th[scope="col"][aria-sort="ascending"]').count(), 1);
      assert.deepEqual(await values.allTextContents(), ["Allow", "Allow", "Deny", "Deny", "Deny"]);
      assert.equal(sent.length, 2, "Queries and sorting stay local");
      for (const width of [1440, 1080, 768, 680, 320]) {
        await page.setViewportSize({ width, height: width === 320 ? 740 : 960 });
        await page.emulateMedia({
          colorScheme: width === 1440 ? "light" : "dark",
          forcedColors: width === 680 ? "active" : "none",
        });
        await page.evaluate(
          (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
          width,
        );
        const fit = await drawer.evaluate((el) => {
          const elements = [el, ...el.querySelectorAll(".body,.adm-filter,.adm-table,td,th,button,code")];
          return elements.filter((n) => n.offsetWidth > 0).every((n) => n.scrollWidth <= n.clientWidth + 2);
        });
        assert.ok(fit, "Drawer, controls and grant names fit at " + width);
        if (width === 680) {
          // Forced colors removes shadows. Adjacent outlines would double
          // the interior lines when focus moves across the sortable table.
          const joined = await drawer.locator("table").evaluate((table) => {
            if (!matchMedia("(forced-colors: active)").matches) return true;
            const first = getComputedStyle(table.querySelector("td"));
            return (
              getComputedStyle(table).borderCollapse === "collapse" &&
              first.outlineStyle === "none" &&
              first.borderWidth === "1px"
            );
          });
          assert.ok(joined, "Forced-colors cells share one line");
        }
        if (width >= 680)
          assert.equal(
            await drawer
              .locator('td[data-label="Role"]')
              .first()
              .evaluate((cell) => {
                const range = document.createRange();
                range.selectNodeContents(cell);
                return range.getClientRects().length;
              }),
            1,
            "Stock role name stays on one line at " + width,
          );
        if (axe && [1440, 320].includes(width)) {
          const violations = await drawer.evaluate(async (el) =>
            (
              await window.axe.run(el, {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              })
            ).violations.map((v) => v.id),
          );
          assert.deepEqual(violations, []);
        }
        await rows.first().scrollIntoViewIfNeeded();
        await shot(String(width));
      }
      const storage = await page.evaluate(() =>
        JSON.stringify([location.href, history.state, sessionStorage, localStorage]),
      );
      assert.doesNotMatch(
        storage,
        /private reader|private role|query only|merged grants|administrator copy|stock:query/,
      );
      await close();
      await launch.scrollIntoViewIfNeeded();
      assert.ok(
        await launch.evaluate((button) => {
          const bounds = button.getBoundingClientRect();
          return (
            bounds.left >= -1 &&
            bounds.right <= innerWidth + 1 &&
            button.scrollWidth <= button.clientWidth + 2 &&
            button.scrollHeight <= button.clientHeight + 2
          );
        }),
        "Matrix entry fits at 320 with twice the normal text size",
      );
      await shot("entry-320");
      await page.setViewportSize({ width: 1100, height: 900 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      f.write([f.roles[0], f.roles[0]]);
      await launch.click();
      await drawer
        .getByRole("alert")
        .filter({ hasText: /changed|refresh/i })
        .waitFor();
      assert.equal(await drawer.locator("tbody tr").count(), 0);
      await close();
      await page.reload();
      await routes.fill("claims");
      await launch.press("Enter");
      await drawer.getByRole("alert").filter({ hasText: /seed/i }).waitFor();
      assert.equal(await drawer.locator("tbody tr").count(), 0);
      await shot("unavailable");
      f.write(f.roles);
      await b("Refresh API documentation", drawer).click();
      await drawer.waitFor({ state: "detached" });
      await routes.fill("claims");
      await launch.click();
      await filter.waitFor();
      assert.equal(await filter.inputValue(), "");
      await close();
      // Delay a real read and close its drawer before the host replies.
      // It must not replace the next drawer or restore its old contents.
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const matrixRead = (r) =>
        r.url() === origin + "/admin" &&
        r.method() === "POST" &&
        r.postDataJSON().action === "permissionMatrix";
      const hold = async (route) => {
        if (matrixRead(route.request())) await gate;
        await route.continue();
      };
      await page.route(origin + "/admin", hold);
      let delayed;
      try {
        [delayed] = await Promise.all([page.waitForRequest(matrixRead), launch.click()]);
        await drawer.getByText(/Checking the saved routes/).waitFor();
        await close();
      } finally {
        release();
      }
      // Keep interception in place until the original request is handled.
      assert.equal((await delayed.response())?.status(), 200);
      await page.unroute(origin + "/admin", hold);
      await launch.click();
      await filter.waitFor();
      assert.equal(await drawer.count(), 1);
      assert.equal(await drawer.locator("table").count(), 1);
      await close();
      assert.deepEqual(errors, []);
      t.diagnostic(
        "Configured seed, no local seed, changed revision, invalid duplicate, and recovery verified.",
      );
    },
  );
