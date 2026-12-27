const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { unzipSync } = require("fflate");

async function client(t, origin) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const btn = (name, root = page) => root.getByRole("button", { name, exact: true });
  const dialog = page.locator("dialog[open]").last();
  const pick = async (name, choice) => {
    await dialog.getByRole("button", { name: new RegExp("^" + name + " · ") }).click();
    await page.getByRole("option", { name: choice, exact: true }).click();
  };
  const route = (params) => page.goto(origin + "/?" + params);
  async function view(name) {
    for (const [width, scale, theme, forced] of [
      [1440, 100, "light", "none"],
      [768, 100, "dark", "none"],
      [320, 200, "dark", "none"],
      [768, 100, "light", "active"],
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce", forcedColors: forced });
      await page.evaluate((s) => (document.documentElement.style.fontSize = s + "%"), scale);
      await page.waitForTimeout(115);
      const overflow = await dialog.evaluate((el) =>
        Math.max(
          document.documentElement.scrollWidth - innerWidth,
          el.scrollWidth - el.clientWidth,
          ...[...el.querySelectorAll(".body,header,footer,button,label")]
            .filter((x) => x.clientWidth > 0)
            .map((n) => n.scrollWidth - n.clientWidth),
        ),
      );
      assert.ok(overflow <= 2, name + " overflow " + overflow + " at " + width);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(
            process.env.KP_EVIDENCE,
            name + "-" + width + "-" + (forced === "active" ? "forced" : theme) + ".png",
          ),
        });
    }
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce", forcedColors: "none" });
  }
  return { page, errors, btn, dialog, pick, route, view };
}
test("draft module transfers preserve service selection, review consequences and generate scoped copies", async (t) => {
  const server = await require("../../gui/server")({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const { page, errors, btn, dialog, pick, route, view } = await client(t, origin);
  const writes = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") writes.push(new URL(r.url()).pathname);
  });
  const draft = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  await route("view=module&module=supplier");
  await btn("Move or copy").press("Enter");
  const original = await draft();
  await btn("Cancel", dialog).press("Enter");
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(await draft(), original);
  assert.ok(await btn("Move or copy").evaluate((el) => el === document.activeElement));
  await btn("Move or copy").click();
  await dialog.getByLabel("New service name").fill("vendors");
  await view("draft-transfer");
  await btn("Review move", dialog).click();
  assert.match(await dialog.innerText(), /supplier/);
  await view("draft-review");
  await btn("Back", dialog).click();
  assert.equal(await dialog.getByLabel("New service name").inputValue(), "vendors");
  await page.keyboard.press("Escape");
  await btn("Keep editing").click();
  await btn("Review move", dialog).click();
  await btn("Move 1 module", dialog).click();
  await btn("Move or copy").waitFor();
  const moved = await draft();
  assert.equal(moved.modules.find((m) => m.name === "supplier").service, "vendors");
  await route("view=service&owner=vendors");
  await btn("Duplicate service").click();
  await dialog.getByLabel("New service name").fill("purchasing");
  await btn("Review copy", dialog).click();
  await btn("Copy 1 module", dialog).click();
  await btn("View module supplier").click();
  const copy = await draft();
  const owner = (name) => copy.architecture.services.find((m) => m.name === name).id;
  const selected = () => new URL(page.url()).searchParams.get("memberId");
  assert.equal(selected(), owner("purchasing"));
  await btn("Edit fields").click();
  assert.equal(selected(), owner("purchasing"));
  await page.reload();
  await btn("Add field").waitFor();
  assert.equal(selected(), owner("purchasing"));
  await page.keyboard.press("Control+k");
  await page.getByLabel("Search tools").fill("vendors");
  await btn("Module · supplier · vendors", dialog).click();
  assert.equal(selected(), owner("vendors"));
  await page.locator("#rail").getByLabel("Find module").fill("purchasing");
  await btn("supplier · purchasing", page.locator("#rail")).click();
  assert.equal(selected(), owner("purchasing"));
  await route("view=module&module=supplier");
  assert.equal(await btn("Edit module").count(), 0, "An ambiguous URL never edits the first owner");
  await route("view=module&module=supplier&memberId=" + owner("vendors"));
  await btn("Move or copy").click();
  await pick("Action", "Copy");
  await pick("Destination", "purchasing");
  await btn("Review copy", dialog).click();
  await dialog.getByRole("alert").filter({ hasText: "already owns supplier" }).waitFor();
  await dialog.getByLabel("Name prefix").fill("billing");
  await btn("Review copy", dialog).click();
  await btn("Copy 1 module", dialog).click();
  await btn("Edit module").waitFor();
  assert.equal(
    (await draft()).modules.filter((m) => m.name === "billingSupplier" && m.service === "purchasing").length,
    1,
  );
  assert.deepEqual(writes, []);
  await route("view=overview");
  const downloading = page.waitForEvent("download", { timeout: 100000 });
  await btn("Generate project").click();
  const zip = unzipSync(fs.readFileSync(await (await downloading).path()));
  const files = Object.keys(zip);
  for (const service of ["vendors", "purchasing"])
    assert.ok(
      files.includes("inventory-api/services/" + service + "/internal/modules/supplier/supplier.spec.json"),
      service,
    );
  assert.ok(
    files.includes(
      "inventory-api/services/purchasing/internal/modules/billingSupplier/billingSupplier.spec.json",
    ),
  );
  await route("view=module&module=billingSupplier&memberId=" + owner("purchasing"));
  await btn("Edit module").click();
  await pick("Placement", "Module in inventory-api");
  await dialog.getByText(/purchasing → inventory-api/).waitFor();
  await btn("Apply changes", dialog).click();
  assert.equal(selected(), owner("inventory-api"));
  await page.reload();
  await btn("Edit module").waitFor();
  assert.equal((await draft()).modules.find((m) => m.name === "billingSupplier").service, undefined);
  assert.deepEqual(errors, []);
});

test("an existing service transfer is recoverable after a lost apply response", async (t) => {
  const { root, origin, pick } = await require("../workspace-fixture.cjs")(t, "node");
  const { page, errors, btn, dialog, pick: select, view } = await client(t, origin);
  await page.goto(origin + "/?view=workspace&member=catalog#project=" + (await pick()));
  await btn("Move module").press("Enter");
  const original = fs.readFileSync(path.join(root, "services.json"));
  await select("Module", "product");
  await select("Destination", "vendors");
  await btn("Cancel", dialog).press("Enter");
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(fs.readFileSync(path.join(root, "services.json")), original);
  assert.ok(fs.existsSync(path.join(root, "services/catalog/src/modules/product/product.spec.js")));
  assert.ok(await btn("Move module").evaluate((el) => el === document.activeElement));
  await btn("Move module").click();
  await view("source-selection");
  const review = async () => {
    await btn("Review transfer", dialog).click();
    await btn("Move 1 module", dialog).waitFor({ timeout: 45000 });
  };
  await review();
  await dialog.locator("summary").filter({ hasText: "Data and rollback plan" }).click();
  await dialog.getByText("Verify the data", { exact: true }).waitFor();
  await dialog.locator("summary").filter({ hasText: "Data and rollback plan" }).click();
  await dialog.locator("summary").filter({ hasText: "Reviewed files" }).click();
  await dialog.getByRole("list", { name: "Reviewed files" }).waitFor();
  await view("source-consequences");
  await btn("Back", dialog).click();
  await btn("Destination · vendors", dialog).waitFor();
  assert.ok(fs.existsSync(path.join(root, "services/catalog/src/modules/product/product.spec.js")));
  await review();
  let writes = 0;
  await page.route("**/apply", async (route) => {
    writes++;
    const result = await route.fetch();
    assert.equal(result.status(), 200);
    await route.abort("failed");
  });
  await btn("Move 1 module", dialog).click();
  await btn("Check status", dialog).waitFor();
  await page.reload();
  await btn("Check status", dialog).click();
  await btn("Done", dialog).click();
  assert.equal(writes, 1);
  const owners = JSON.parse(fs.readFileSync(path.join(root, "services.json"), "utf8")).services;
  assert.ok(!owners.find((s) => s.name === "catalog").owns.includes("product"));
  assert.ok(owners.find((s) => s.name === "vendors").owns.includes("product"));
  await page.unroute("**/apply");
  await btn("Review rollback").click();
  await btn("Restore 1 module", dialog).waitFor();
  await view("source-rollback");
  await btn("Restore 1 module", dialog).click();
  await btn("Done", dialog).click();
  assert.equal(await btn("Review rollback").count(), 0);
  assert.ok(fs.existsSync(path.join(root, "services/catalog/src/modules/product/product.spec.js")));
  assert.ok(!fs.existsSync(path.join(root, "services/vendors/src/modules/product/product.spec.js")));
  assert.deepEqual(errors, []);
});
