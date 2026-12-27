const test = require("node:test");
const assert = require("node:assert/strict");
const { project, open, isolate } = require("./fixture-admin-actions.cjs");
const { browserType } = require("./fixture-engine.cjs");
const { signAccessToken } = require("../../templates/core/iam/tokens");
const setup = require("../workspace-fixture.cjs");

const limit = { timeout: 240000 };
async function choose(page, name, label) {
  const trigger = page.getByRole("button", { name: new RegExp("^" + name + " · ") });
  await trigger.press("Enter");
  await page.getByRole("option", { name: label, exact: true }).click();
}

test(
  "API requests use the refreshed library after a stale save and keep a neighbouring editor's checks",
  limit,
  async (t) => {
    const { root, run, env } = project(t);
    run("m", "product", "-f", "name:string!,source:file", "--files");
    run("m", "supplier", "-f", "name:string!");
    run("migrate", "create", "base");
    run("migrate", "apply");
    const { page, main, route, click, button, form, dialog, fill, post, start, stop, shot } = await open(
      t,
      root,
    );
    const host = await start();
    try {
      const token = signAccessToken(
        { userId: "reporter", permissions: ["product:read", "supplier:read"] },
        { secret: env.JWT_SECRET },
      );
      await post("admin", "bearer", { token });
      const { archiveScope, swagger } = await post("admin", "describe");
      assert.ok(swagger && archiveScope);
      const studio = (operation, options = {}) =>
        post("admin", "studio", { archiveScope, operation, ...options });
      const before = await studio("library");
      assert.equal(before.requests.length, 0);
      await route("api");
      const swaggerLink = main.getByRole("link", { name: "Swagger UI", exact: true });
      await swaggerLink.waitFor();
      assert.equal(await swaggerLink.getAttribute("href"), host + "/docs");
      const [docs] = await Promise.all([page.context().waitForEvent("page"), swaggerLink.click()]);
      await docs.waitForLoadState("domcontentloaded");
      assert.equal(new URL(docs.url()).origin, host);
      assert.equal(await docs.evaluate(() => window.opener === null), true);
      await docs.close();

      let refused = 2;
      const versions = [];
      await page.route("**/admin", (request) => {
        const { action, operation, version } = request.request().postDataJSON();
        if (action === "studio") {
          if (operation === "library" && refused > 0) {
            refused--;
            return request.abort("failed");
          }
          if (operation === "save") versions.push(version);
        }
        return request.continue();
      });
      await click("Save request", main);
      await click("Refresh library", main);
      await button("Refresh library", main).press("Enter");
      await main.getByText("Library refreshed.", { exact: true }).waitFor();
      assert.equal(refused, 0);
      await page.reload();
      refused = 1;
      await click("Collections", main);
      await button("Retry", main).press("Enter");
      await button("Generate checks", main).waitFor();
      assert.equal(refused, 0);
      await click("Request", main);
      await choose(page, "Module filter", "supplier");
      await main.getByRole("button", { name: /^Endpoint · GET .*suppliers/ }).waitFor();
      await choose(page, "Module filter", "product");
      await button("Endpoint · GET /api/v1/products", main).waitFor();

      const draft = async () => {
        await click("Save request", main);
        await fill("Request name", "Stock lookup");
        await fill("Collection name", "Inventory");
        await fill("Expected status", "500");
        await click("Save request", form);
        assert.ok(await form.getByLabel("Expected status").evaluate((el) => el.validity.rangeOverflow));
        await fill("Expected status", "200");
      };
      await draft();
      const competing = await studio("generate", {
        version: before.version,
        module: "supplier",
        extra: "none",
        collection: "Vendor checks",
        includeRecord: false,
      });
      assert.ok(competing.requests?.length > 0);
      const stale = page.waitForResponse(
        (r) => r.url().endsWith("/admin") && r.request().postDataJSON().operation === "save",
      );
      await click("Save request", form);
      assert.equal((await stale).status(), 422);
      await form.getByText(/collection changed/i).waitFor();
      assert.equal(await form.getByLabel("Request name").inputValue(), "Stock lookup");
      await page.keyboard.press("Escape");
      await click("Discard changes", dialog("Unsaved changes"));
      await button("Refresh library", main).press("Enter");
      await main.getByText("Library refreshed.", { exact: true }).waitFor();
      assert.equal(versions.length, 1, "A refresh must not retry a failed save");
      assert.ok(await button("Endpoint · GET /api/v1/products", main).isVisible());
      await draft();
      await fill("Response path", "items");
      const another = await studio("generate", {
        version: competing.version,
        module: "supplier",
        extra: "none",
        collection: "Vendor spot check",
        includeRecord: false,
      });
      const saveResponse = () =>
        page.waitForResponse(
          (r) => r.url().endsWith("/admin") && r.request().postDataJSON().operation === "save",
        );
      const second = saveResponse();
      await click("Save request", form);
      assert.equal((await second).status(), 422);
      await form.getByText(/collection changed/i).waitFor();
      const refresh = button("Refresh library", form);
      assert.ok(await refresh.isVisible(), "A confirmed conflict needs recovery inside the open dialog");
      for (const [width, colorScheme, forcedColors] of [
        [1440, "light", "none"],
        [768, "dark", "active"],
        [320, "dark", "none"],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 700 : 920 });
        await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
        await page.evaluate((px) => {
          document.documentElement.style.fontSize = px === 320 ? "200%" : "";
        }, width);
        await refresh.scrollIntoViewIfNeeded();
        const result = await form.evaluate((dialog) => {
          const buttons = [...dialog.querySelectorAll("footer button")];
          const box = buttons.at(-1).getBoundingClientRect();
          return {
            fits: [document.documentElement, dialog, ...buttons].every(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
            even: new Set(buttons.map((el) => el.offsetHeight)).size === 1,
            reachable:
              box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0 && box.bottom <= innerHeight + 1,
          };
        });
        await shot("studio-conflict-" + width);
        assert.deepEqual(
          result,
          { fits: true, even: true, reachable: true },
          "Conflict recovery at " + width,
        );
      }
      const checkDraft = async () => {
        for (const [label, value] of [
          ["Request name", "Stock lookup"],
          ["Collection name", "Inventory"],
          ["Expected status", "200"],
          ["Response path", "items"],
        ])
          assert.equal(await form.getByLabel(label).inputValue(), value);
        assert.equal(versions.length, 2, "A refresh must not send a save");
        assert.ok(await form.getByText(/GET \/api\/v1\/products · Current session/).isVisible());
      };
      refused = 1;
      await refresh.press("Enter");
      await form.getByText(/Could not refresh/).waitFor();
      assert.equal(refused, 0);
      await checkDraft();
      await refresh.click();
      await form.getByText(/Library refreshed\. Review/).waitFor();
      await checkDraft();
      assert.ok(!(await refresh.isVisible()));
      await page.waitForFunction(
        (input) => document.activeElement === input,
        await form.getByLabel("Request name").elementHandle(),
      );
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
      await shot("studio-draft-after-refresh");
      const retry = page.waitForResponse(
        (r) => r.url().endsWith("/admin") && r.request().postDataJSON().operation === "save",
      );
      await click("Save request", form);
      const response = await retry;
      assert.equal(
        response.status(),
        200,
        "Refresh library must load the current saved version before the next request",
      );
      assert.deepEqual(versions, [before.version, competing.version, another.version]);
      await main.getByText("Request saved.", { exact: true }).waitFor();
      const latest = await studio("library");
      assert.deepEqual(latest.requests.slice(0, another.requests.length), another.requests);
      assert.equal(latest.requests.length, another.requests.length + 1);
      const added = latest.requests.find((r) => r.name === "Stock lookup");
      assert.equal(added.expect.status, 200);
      assert.equal(added.expect.path, "items");
      assert.equal(added.route, "GET /api/v1/products");
      await click("Generate checks", main);
      await choose(page, "Test module", "supplier");
      await fill("Collection name", "Purchasing");
      await click("Create checks", form);
      await main.getByText("Checks created.", { exact: true }).waitFor();
      const generated = (await studio("library")).requests.filter((r) => r.collection === "Purchasing");
      assert.deepEqual(
        generated.map((r) => [r.route, r.profile, r.expect.status]),
        [
          ["GET /api/v1/suppliers", "session", 200],
          ["GET /api/v1/suppliers", "anonymous", 401],
          ["GET /api/v1/suppliers/{supplierId}", "session", 404],
        ],
      );
      await shot("studio-after-refresh");
      await click("Request", main);
      await choose(page, "Endpoint", "POST /api/v1/products/{productId}/files");
      await button("Choose stored file", main).waitFor();
      await button("Open File storage", main).press("Enter");
      await page.waitForURL((url) => url.searchParams.get("view") === "files");
      await page.locator("#heading").filter({ hasText: "File storage" }).waitFor();
      const baseline = await studio("library");
      assert.equal(baseline.history.length, 0);

      // A second tab can change the active service account mid-recovery.
      await route("api");
      await choose(page, "Module filter", "product");
      await button("Endpoint · GET /api/v1/products", main).waitFor();
      await draft();
      await fill("Request name", "Protected draft");
      const newer = await studio("generate", {
        version: baseline.version,
        module: "supplier",
        extra: "none",
        collection: "Later checks",
        includeRecord: false,
      });
      const conflict = saveResponse();
      await click("Save request", form);
      assert.equal((await conflict).status(), 422);
      await refresh.waitFor();
      const replacement = signAccessToken(
        { userId: "other", permissions: ["supplier:read"] },
        { secret: env.JWT_SECRET },
      );
      await post("admin", "bearer", { token: replacement });
      const active = await post("admin", "describe");
      assert.ok(active.archiveScope && active.archiveScope !== archiveScope);
      await refresh.click();
      await form.getByText(/service session changed/i).waitFor();
      assert.equal(await form.getByLabel("Request name").inputValue(), "Protected draft");
      assert.equal(await button("Save request", form).count(), 0);
      assert.equal(versions.length, 4);
      const current = await studio("library", { archiveScope: active.archiveScope });
      assert.equal(current.version, newer.version);
      assert.ok(!current.requests.some((r) => r.name === "Protected draft"));
      await page.keyboard.press("Escape");
      await click("Discard changes", dialog("Unsaved changes"));
    } finally {
      await stop();
    }
  },
);

test(
  "API explorer recovers an obsolete local service filter without issuing a sibling request",
  limit,
  async (t) => {
    isolate(t);
    const ws = await setup(t, "node");
    const reader = await ws.pick();
    const { revision } = await ws.request("/project", {}, 200, reader);
    const { session } = await ws.request("/service", { name: "catalog", revision }, 200, reader);
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 768, height: 900 },
      colorScheme: "dark",
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(18000);
    const button = (name) => page.getByRole("button", { name, exact: true });
    let sends = 0;
    page.on("request", (req) => {
      if (req.url().endsWith("/admin") && req.postDataJSON().action === "call") sends++;
    });
    await page.goto(ws.origin + "/?view=api#project=" + session).catch(() => {
      throw Error("Could not open synthetic service");
    });
    // A previously selected member is absent from the live workspace. Keep
    // the real membership and endpoint directory intact.
    await page.evaluate(
      ({ session, reader }) => {
        sessionStorage.setItem("kimepop.workspace-entry." + session, reader);
        history.replaceState({ ...history.state, apiService: "removed-service", apiModule: "oldModule" }, "");
      },
      { session, reader },
    );
    await page.reload();
    await button("Explorer").click();
    await page.getByText("This service is no longer available in the workspace.", { exact: true }).waitFor();
    assert.equal(await button("Open catalog GET /api/v1/products").count(), 0);
    await button("Show all services").press("Enter");
    await button("Open catalog GET /api/v1/products").waitFor();
    assert.ok(await button("Service filter · All services").evaluate((el) => el === document.activeElement));
    assert.ok(await button("Module filter · All modules").isVisible());
    assert.equal(sends, 0);
  },
);
