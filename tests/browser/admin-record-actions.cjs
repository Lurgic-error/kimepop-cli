const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { open, project } = require("./fixture-admin-actions.cjs");
const { signAccessToken } = require("../../templates/core/iam/tokens");
const { writeJSON } = require("../../gui/settings");

const task = { timeout: 420000 };
const view = (page, target) => page.waitForURL((url) => url.searchParams.get("view") === target);
const panel = (page, name) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name }) })
    .last();
const region = (page, name) => page.getByRole("region", { name, exact: true });
const address = (page, view, params = {}) => {
  const url = new URL(page.url());
  url.search = "?" + new URLSearchParams({ view, ...params });
  return url.href;
};
const visit = (page, view, params) =>
  page.goto(address(page, view, params)).catch(() => {
    throw Error("Could not open " + view);
  });

test(
  "audit reloads the current review after a destination change and never sends an obsolete archive",
  task,
  async (t) => {
    const { root, env } = project(t, "node");
    const { page, main, route, button, click, shot, dialog } = await open(t, root);
    const state = path.join(
      env.KIMEPOP_GUI_HOME,
      createHash("sha256").update(fs.realpathSync(root)).digest("hex"),
    );
    const log = require("../../gui/activity")(state, fs.realpathSync(root));
    const event = { id: randomUUID(), description: "POST /fixture" };
    log.append({ ...event, state: "pending" });
    log.append({ ...event, state: "complete", status: 201 });
    const original = log.inspect().checkpoint;
    const config = path.join(state, "archive.json");
    const until = new Date(Date.now() + 2 * 86400000).toISOString().replace(/\.\d+Z$/, "Z");
    const profile = {
      origin: "https://127.0.0.1:1",
      put: "https://127.0.0.1:1/archive?put=example",
      head: "https://127.0.0.1:1/archive?head=example",
      kms: "example",
      until,
    };
    writeJSON(config, {});
    await route("audit");
    const reload = button("Reload review", main);
    await reload.waitFor();
    await main.getByText(/Check the private archive destination/).waitFor();
    writeJSON(config, profile);
    await reload.press("Enter");
    await click("Review archive");
    const review = dialog("Lock receipt archive");
    await review.getByText(/Upload 2 receipts/).waitFor();
    assert.ok(!(await review.innerText()).includes("=example"));
    // Remove the destination before the first confirmation. The host must
    // reject it before any upload. No storage endpoint is required.
    fs.unlinkSync(config);
    const decision = page.waitForResponse(
      (r) => r.url().endsWith("/admin") && r.request().postDataJSON()?.action === "archive-submit",
    );
    await click("Lock 2 receipts", review);
    assert.equal((await decision).status(), 422);
    await main.getByText(/Archive review changed/).waitFor();
    writeJSON(config, {});
    await reload.click();
    await main.getByText(/Check the private archive destination/).waitFor();
    fs.unlinkSync(config);
    await reload.press("Enter");
    await main.getByText(/To lock console activity/).waitFor();
    assert.equal(await reload.count(), 0);
    assert.equal(log.inspect().checkpoint, original);
    assert.equal(fs.readdirSync(state).filter((name) => name.startsWith("archive-")).length, 0);
    await shot("retention-reloaded");
  },
);

test(
  "record and reference controls preserve identity, clear marked IDs, reconcile a lost request and refresh counts",
  task,
  async (t) => {
    const { root, run, env } = project(t);
    run("m", "category", "-f", "name:string!");
    run(
      "m",
      "product",
      "-f",
      "name:string!,cost:integer,category:ref(category),onSale:boolean,tier:enum(standard,premium)",
    );
    for (const name of ["category", "product"]) {
      const specFile = path.join(root, "internal/modules", name, name + ".spec.json");
      const spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
      fs.writeFileSync(specFile, JSON.stringify({ ...spec, auditTrail: true }));
    }
    run("generate");
    run("migrate", "create", "base");
    run("migrate", "apply");
    const { page, route, button, click, main, dialog, back, fill, field, post, start, stop, shot } =
      await open(t, root);

    // Interrupt one read in each layer. The real project and service answer
    // the subsequent reads. A lost send below never reaches the host.
    const faults = new Set(["describe", "archive-service-review"]);
    let dropped = 0;
    let pending, proposed;
    const select = async (name, option) => {
      await page.getByRole("button", { name: new RegExp("^" + name + " · ") }).press("Enter");
      await page.getByRole("option", { name: option, exact: true }).click();
      assert.ok(await button(name + " · " + option).evaluate((el) => el === document.activeElement));
    };
    const checks = [];
    await page.route("**/admin", async (request) => {
      const { action, route, id } = request.request().postDataJSON();
      if (action === "call" && route === "POST /api/v1/products") {
        dropped++;
        pending = id;
        const { onSale, tier } = request.request().postDataJSON().body;
        proposed = { onSale, tier };
        return request.abort("failed");
      }
      if (action === "status") checks.push(id);
      if (faults.delete(action === "call" ? route : action)) return request.abort("failed");
      return request.continue();
    });
    await route("records");
    await click("Retry", main);
    await click("Server", panel(page, "Connect to the service"));
    await view(page, "server");
    await button("Start server").waitFor();
    const host = await start();
    try {
      const { grants } = await post("admin", "describe");
      const permissions = grants.filter((g) => /^(product|category):/.test(g) && !g.includes("*"));
      const token = signAccessToken({ userId: "inventory-reader", permissions }, { secret: env.JWT_SECRET });
      const call = async (method, collection, body) => {
        const response = await fetch(host + "/api/v1/" + collection, {
          method,
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: body && JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
        assert.equal(response.status, method === "POST" ? 201 : 200, method + " " + collection);
        return response.json();
      };
      const categories = [],
        products = [];
      for (let i = 1; i <= 21; i++)
        categories.push((await call("POST", "categories", { name: "Category " + i })).data.categoryId);
      for (let i = 1; i <= 51; i++)
        products.push((await call("POST", "products", { name: "Stock " + i, cost: i })).data.productId);
      assert.equal(new Set(products).size, 51);
      await back("records");
      await click("Use token");
      await fill("Bearer token", token).catch(() => {
        throw Error("Cannot fill the temporary token");
      });
      await click("Use token", page.locator("dialog[open]"));
      await button("Disconnect token").waitFor();
      await visit(page, "records", { module: "product", queue: "inbox" });
      await click("All records", panel(page, "Task inbox unavailable"));
      assert.ok(!new URL(page.url()).searchParams.has("queue"));
      const records = region(page, "Records");
      await records.waitFor();
      if (!(await records.locator('[data-label="cost"]').count())) {
        await visit(page, "records", { module: "product" });
      }
      await button("Next", main).waitFor();
      faults.add("GET /api/v1/products");
      await page.reload();
      await click("Reload", main);
      const ids = () => records.locator("tbody td code").allTextContents();
      await button("Next", main).waitFor();
      const firstPage = await ids();
      assert.equal(firstPage.length, 50);
      await click("Next", main);
      await button("Previous", main).waitFor();
      const last = await ids();
      assert.equal(last.length, 1);
      assert.deepEqual([...firstPage, ...last].sort(), products.slice().sort());
      await button("Previous", main).press("Enter");
      await button("Next", main).waitFor();
      assert.deepEqual(await ids(), firstPage);

      const initial = firstPage[0];
      const selected = records.getByRole("checkbox", { name: "Select record " + initial });
      await selected.press("Space");
      await button("Clear selection", main).press("Enter");
      const search = field("Search Records", main);
      assert.ok(await search.evaluate((el) => el === document.activeElement));
      assert.ok(!(await selected.isChecked()));
      assert.equal(await button("Archive selected", main).count(), 0);

      // Deliberately deny clipboard access. The fallback must expose only the
      // permitted record ID, without reading or modifying the system clipboard.
      await page.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async () => {
              throw new Error("No clipboard in this test");
            },
          },
        }),
      );
      await search.fill(initial);
      await click("Copy " + initial, records);
      await page.getByText("Select the ID to copy it.", { exact: true }).first().waitFor();
      assert.deepEqual(await ids(), [initial]);
      const opener = button("View record", records);
      await opener.press("Enter");
      const record = dialog("product · " + initial);
      await record.waitFor();
      await click("Done", record);
      assert.ok(await opener.evaluate((el) => el === document.activeElement));
      assert.equal(await search.inputValue(), initial);
      await search.fill("");

      await click("Add record");
      const form = dialog("Add record");
      await fill("name", "Never received", form);
      await select("onSale", "False");
      await select("tier", "premium");
      const browse = button("Browse category references", form);
      await browse.click();
      const choose = dialog("Choose category");
      const choices = choose.locator(".adm-reference-results code");
      await choose.getByText("Page 1", { exact: true }).waitFor();
      const firstIds = await choices.allTextContents();
      assert.equal(firstIds.length, 20);
      await button("Next", choose).press("Enter");
      await choose.getByText("Page 2", { exact: true }).waitFor();
      const tail = await choices.allTextContents();
      assert.deepEqual([...firstIds, ...tail].sort(), categories.slice().sort());
      await click("Previous", choose);
      await choose.getByText("Page 1", { exact: true }).waitFor();
      assert.deepEqual(await choices.allTextContents(), firstIds);
      await click("Cancel", choose);
      assert.ok(await browse.evaluate((el) => el === document.activeElement));
      assert.equal(await field("category", form).inputValue(), "");
      assert.equal(await field("name", form).inputValue(), "Never received");
      await browse.press("Enter");
      await choose.locator(".adm-reference-results button").first().click();
      await choose.waitFor({ state: "hidden" });
      assert.equal(await field("category", form).inputValue(), firstIds[0]);

      await click("Create record", form);
      await button("View activity", main).waitFor();
      assert.equal(dropped, 1);
      assert.deepEqual(proposed, { onSale: false, tier: "premium" });
      await click("View activity", main);
      await view(page, "audit");
      await region(page, "Console activity").waitFor();
      await main.getByText(/To lock console activity/).waitFor();
      assert.equal(await main.getByText(pending, { exact: true }).count(), 0);
      await back("records");
      await click("Check status", main);
      await click("Reconcile", main);
      const reconcile = dialog("Reconcile this attempt");
      await reconcile.getByText(pending, { exact: true }).waitFor();
      await click("Cancel", reconcile);
      assert.equal((await call("GET", "products?limit=1")).meta.total, 51);
      await click("Reconcile", main);
      await click("I checked the saved state", reconcile);
      await button("Add record", main).waitFor();
      assert.equal(await button("Reconcile", main).count(), 0);
      assert.equal(dropped, 1);
      assert.deepEqual(checks, [pending]);
      await shot("records-reconciled");

      await route("audit");
      await main.getByText(/To lock console activity/).waitFor();
      await select("Module", "category");
      await select("Module", "product");
      await fill("Record ID", initial, main);
      await click("Read history", main);
      const history = dialog("Record history");
      await history.getByText("PRODUCT_CREATED", { exact: true }).first().waitFor();
      await click("Reload review", history);
      await history.getByText(/To lock event metadata/).waitFor();
      assert.equal(await history.getByText(initial, { exact: true }).count(), 1);
      assert.equal(faults.size, 0);
      await click("Done", history);
      await route("reports");
      const rows = region(page, "By module");
      const product = rows.getByRole("row").filter({ hasText: "product" });
      await product.getByText("51", { exact: true }).first().waitFor();
      await call("POST", "products", { name: "Increment", cost: 0 });
      await click("Refresh", panel(page, "Record counts"));
      await product.getByText("52", { exact: true }).first().waitFor();
      assert.equal((await call("GET", "products?limit=1")).meta.total, 52);
    } finally {
      await stop();
    }
  },
);
