const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime + " endpoint explorer preserves a filtered workspace and never forwards a request to a sibling",
    async (t) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-api-siblings-"));
      const before = process.env;
      process.env = { ...before, KIMEPOP_GUI_HOME: home, API_PREFIX: "/sandbox/v2" };
      t.after(() => {
        process.env = before;
        fs.rmSync(home, { recursive: true, force: true });
      });
      const ws = await setup(t, runtime);
      const initial = await ws.read();
      const { architecture } = await ws.request("/architecture", { revision: initial.revision });
      const review = await ws.review(initial, { operation: "architecture", architecture });
      if (review.files.length) await ws.apply(review);
      const parent = await ws.pick();
      const current = await ws.request("/project", {}, 200, parent);
      const { session } = await ws.request(
        "/service",
        { name: "catalog", revision: current.revision },
        200,
        parent,
      );
      const directory = { name: "catalog", member: session, action: "endpoints" };
      const table = await ws.request("/service", directory, 200, parent);
      assert.deepEqual(
        table.services.map((s) => s.name),
        ["catalog", "vendors"],
      );
      assert.ok(table.services.every((s) => s.endpoints.some((e) => e.method === "GET")));
      const keys = table.services.flatMap(s => s.endpoints.map(e => e.operationKey));
      assert.equal(new Set(keys).size, keys.length);
      const supplierKey = architecture.resources.find(r => r.service === "vendors" && r.name === "supplier").id + "/GET";
      assert.ok(keys.includes(supplierKey));
      assert.ok(!JSON.stringify(table).includes(session));
      assert.ok(!JSON.stringify(table).includes(ws.root));
      await ws.request("/service", { ...directory, member: randomUUID() }, 422, parent);
      await ws.request("/service", { ...directory, name: "vendors" }, 422, parent);
      await ws.request("/service", { ...directory, url: "http://127.0.0.1/" }, 422, parent);
      await ws.request("/service", directory, 403, session);
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1120, height: 780 },
        colorScheme: runtime === "go" ? "light" : "dark",
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(12000);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.goto(ws.origin + "/?view=api#project=" + session);
      await button("Endpoint · GET /sandbox/v2/products").waitFor();
      assert.equal(await button("Explorer").count(), 0, "Direct entry has no parent grant");
      await page.evaluate(
        ({ session, parent }) => sessionStorage.setItem("kimepop.workspace-entry." + session, parent),
        { session, parent },
      );
      await page.reload();
      await button("Explorer").click();
      const filter = page.getByLabel("Search Workspace endpoints", { exact: true });
      await filter.waitFor();
      assert.ok(await button("Next page").isVisible(), "A long project directory needs paging.");
      await button("Next page").click();
      await page.getByText(/^Page 2 of /).waitFor();
      await filter.fill("NoSuchRoute");
      await page.getByText(/No matching results/).waitFor();
      assert.equal(await button("Previous page").isVisible(), false);
      await filter.fill("");
      await page.getByText(/^Page 1 of /).waitFor();
      const allModules = button("Module filter · All modules");
      assert.ok(await allModules.isVisible(), "Filter the workspace by module before selecting a service");
      await allModules.press("Enter");
      await page.getByRole("option", { name: "product", exact: true }).press("Enter");
      const product = button("Module filter · product");
      assert.ok(await product.evaluate((b) => document.activeElement === b));
      await button("Open catalog GET /api/v1/products").waitFor();
      assert.equal(await page.getByRole("button", { name: /^Open vendors / }).count(), 0);
      await button("Service filter · All services").click();
      await page.getByRole("option", { name: "vendors", exact: true }).click();
      await allModules.click();
      assert.equal(await page.getByRole("option", { name: "product", exact: true }).count(), 0);
      await page.getByRole("option", { name: "supplier", exact: true }).click();
      const supplier = button("Module filter · supplier");
      assert.ok(await supplier.evaluate((b) => document.activeElement === b));
      for (const [width, height, scale = 1] of [
        [1807, 1315],
        [768, 900],
        [320, 740],
        [320, 740, 2],
        [1120, 780],
      ]) {
        await page.setViewportSize({ width, height });
        await page.evaluate((s) => (document.documentElement.style.fontSize = s * 100 + "%"), scale);
        await supplier.scrollIntoViewIfNeeded();
        const layout = await page.locator(".studio-filters").evaluate((group) => {
          const [first, second] = group.children;
          const a = first.getBoundingClientRect(), b = second.getBoundingClientRect();
          // Firefox can report a 0.000015px DOMRect difference for identical
          // grid tracks. Check both the CSS width and the layout pixel width.
          return {
            even: getComputedStyle(first).width === getComputedStyle(second).width &&
              first.offsetWidth === second.offsetWidth && (a.bottom <= b.top || a.height === b.height),
            compact: Math.max(a.height, b.height) <= 3 * parseFloat(getComputedStyle(group).fontSize),
            fullRow: innerWidth > 320 || group.clientWidth >= group.parentElement.clientWidth - 32,
            fits: [group, group.closest(".studio"), document.documentElement].every(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
          };
        });
        assert.deepEqual(
          layout,
          { even: true, compact: true, fullRow: true, fits: true },
          width + "px at " + scale * 100 + "% text",
        );
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-filters-" + width + "-" + scale + ".png"),
          });
      }
      await filter.fill(supplierKey);
      await page.getByText(supplierKey, { exact: true }).waitFor();
      await filter.fill("GET /api/v1/suppliers");
      const open = button("Open vendors GET /api/v1/suppliers");
      await open.waitFor();
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-studio-explorer.png") });
      await open.press("Enter");
      await button("Endpoint · GET /sandbox/v2/suppliers").waitFor();
      assert.equal(new URL(page.url()).searchParams.get("module"), "supplier");
      assert.equal(new URL(page.url()).searchParams.get("endpoint"), "GET /sandbox/v2/suppliers");
      assert.equal(await page.getByLabel("Query parameters", { exact: true }).inputValue(), "");
      await page.goBack();
      await open.waitFor();
      assert.equal(await filter.inputValue(), "GET /api/v1/suppliers");
      assert.equal(await button("Service filter · vendors").count(), 1);
      assert.equal(await supplier.count(), 1);
      assert.ok(await open.evaluate((b) => document.activeElement === b));
      await page.evaluate(() => history.replaceState({ ...history.state, apiModule: "retired" }, ""));
      await page.reload();
      await button("Show all modules").waitFor();
      assert.equal(await open.count(), 0, "A missing module never silently redirects");
      await button("Show all modules").press("Enter");
      await allModules.and(page.locator(":focus")).waitFor();
      assert.equal(await button("Service filter · vendors").count(), 1);
      assert.deepEqual(errors, []);
    },
  );
