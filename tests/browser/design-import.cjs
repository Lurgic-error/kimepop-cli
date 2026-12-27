const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { unzipSync } = require("fflate");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");

function reopenZip(t, zip) {
  const folder = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-import-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  for (const [name, bytes] of Object.entries(zip)) {
    const file = path.resolve(folder, name);
    assert.ok(file.startsWith(folder + path.sep));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  const root = path.join(folder, "inventory-api");
  const host = require("../../gui/service-workspace")(root);
  t.after(() => host.operations.close());
  const restored = host.read();
  assert.equal(restored.drift, false);
  assert.equal(restored.architectureDrift, false);
  return { restored, root };
}
async function fixture(t, embedded = false) {
  let origin;
  if (embedded) {
    const child = require("node:child_process").spawn(
      process.env.KIMEPOP_GUI_TEST_GO,
      ["gui", "--designer", "--port", "0"],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    t.after(() => child.kill());
    origin = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => reject(Error("The embedded designer stopped before loading.")));
      let output = "";
      child.stdout.on("data", (part) => {
        output += part;
        const url = output.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (url) resolve(url[0]);
      });
    });
  } else {
    const server = await host({ port: "0", chooseFolder: null });
    t.after(() => server.close());
    origin = "http://127.0.0.1:" + server.address().port;
  }
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(6600);
  const errors = [],
    posts = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
  });
  const url = origin + "/?view=projects";
  await page.goto(url);
  const btn = (name, root = page) => root.getByRole("button", { name, exact: true });
  await btn("Combine designs").waitFor();
  await page.waitForFunction(() => !!localStorage.getItem("kimepop.design.1"));
  const dialog = page.getByRole("dialog", { name: "Combine designs" });
  const start = async () => {
    await btn("Combine designs").click();
    await dialog.waitFor();
  };
  const pick = async (files) => {
    const pending = page.waitForEvent("filechooser");
    await btn("Choose designs", dialog).click();
    const picker = await pending;
    assert.equal(picker.isMultiple(), true);
    await picker.setFiles(
      files.map(([name, d]) => ({
        name,
        mimeType: "application/json",
        buffer: Buffer.from(typeof d === "string" ? d : JSON.stringify(d)),
      })),
    );
  };
  const keys = () =>
    page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("kimepop.service.")));
  const original = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  async function view(state) {
    for (const [width, scale, scheme, forced] of [
      [1440, 100, "light", "none"],
      [768, 100, "dark", "none"],
      [320, 200, "dark", "none"],
      [768, 100, "light", "active"],
    ]) {
      await page.setViewportSize({ width, height: 880 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce", forcedColors: forced });
      await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), scale);
      await page.waitForTimeout(130);
      const dimensions = await dialog.evaluate((d) =>
        [
          document.documentElement,
          d,
          ...d.querySelectorAll("button,header,footer,summary,.body,label,.wf-layout,.wf-block"),
        ]
          .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 2)
          .map((n) => [n.tagName, n.className, n.scrollWidth - n.clientWidth]),
      );
      assert.deepEqual(dimensions, [], state + " " + width + " " + JSON.stringify(dimensions.slice(0, 4)));
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(
            process.env.KP_EVIDENCE,
            state + "-" + width + "-" + (forced === "active" ? "forced" : scheme) + ".png",
          ),
        });
    }
    await page.setViewportSize({ width: 1440, height: 930 });
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce", forcedColors: "none" });
  }
  const { starter, projectModel } = await import("../../gui/web/design.mjs");
  const a = starter();
  a.database = a.nodeDatabase = "sqlite";
  a.modules[0].fields.push({
    name: "categoryId",
    type: "ref",
    arg: "category",
    required: false,
    array: false,
  });
  a.modules[0].behavior = {
    permissions: { read: "stock:read" },
    initialStatus: "draft",
    transitions: { draft: ["active"], active: ["archived"], archived: [] },
  };
  a.architecture = projectModel.architectureFor(a);
  a.architecture.requirements = [
    {
      id: "SR1",
      service: a.name,
      module: "product",
      owner: "Store",
      test: "access",
      workflow: "draft",
      rule: "",
      criteria: "Check stock",
      operation: "find",
    },
  ];
  const b = starter();
  b.runtime = "node";
  b.database = b.nodeDatabase = "sqlite";
  b.modules = b.modules.slice(0, 1);
  b.architecture = projectModel.architectureFor(b);
  b.architecture.services[0].owner = "Logistics";
  return { page, btn, dialog, a, b, start, pick, keys, original, posts, errors, view };
}

test("combine 37 separate designs without dropping a service or its local modules", async (t) => {
  const { page, btn, dialog, start, pick, original, errors } = await fixture(t);
  const { starter, projectModel } = await import("../../gui/web/design.mjs");
  const before = await original();
  const files = Array.from({ length: 37 }, (_, i) => {
    const d = { ...starter(), name: "unit-" + i, runtime: i % 2 ? "node" : "go" };
    d.architecture = projectModel.architectureFor(d);
    return [d.name + ".json", d];
  });
  await start();
  await pick(files);
  await btn("Remove unit-36.json").waitFor({ timeout: 15000 });
  await btn("Continue").press("Enter");
  await dialog.getByLabel("Workspace name").fill("Combined");
  await btn("Review import").press("Enter");
  await dialog.getByText("37 designs → 37 services · 111 modules", { exact: true }).waitFor();
  await btn("Create draft").press("Enter");
  await page.waitForURL((u) => u.searchParams.has("service") && u.searchParams.get("view") === "overview");
  await btn("Architecture").first().press("Enter");
  const summary = page.locator(".architecture-stage .graph-title");
  await summary.getByText("Combined", { exact: true }).waitFor();
  await summary.getByText("37 services · 111 modules", { exact: true }).waitFor();
  await page.reload();
  await summary.getByText("37 services · 111 modules", { exact: true }).waitFor();
  assert.equal(await page.locator(".arch-node").count(), 37);
  assert.equal(await original(), before);
  assert.deepEqual(errors, []);
});

test("combine designs preserves source drafts, resolves aliases and generates independent Go and Node services", async (t) => {
  const { page, btn, dialog, a, b, start, pick, keys, original, posts, errors, view } = await fixture(t);
  const before = await original();
  await start();
  await pick([
    ["stock.kimepop.json", a],
    ["web.kimepop.json", b],
  ]);
  await btn("Remove web.kimepop.json").waitFor();
  await view("files");
  await btn("Continue").click();
  await dialog.getByLabel("Workspace name").fill("Warehouse");
  await btn("Review import").click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: /service name.*inventory-api/i })
    .waitFor();
  await view("blocked");
  await page.setViewportSize({ width: 320, height: 600 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await btn("Review import").click();
  await page.waitForFunction(() => {
    const focused = document.activeElement;
    const box = focused.getBoundingClientRect();
    return focused.matches('[role="alert"]') && box.top >= 0 && box.bottom <= innerHeight;
  });
  await btn("Back").scrollIntoViewIfNeeded();
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize({ width: 1440, height: 930 });
  const name = dialog.getByLabel("Service name for inventory-api in web.kimepop.json");
  await name.fill("retail");
  await page.keyboard.press("Escape");
  await btn("Keep editing").click();
  assert.equal(await name.inputValue(), "retail");
  await btn("Review import").click();
  await btn("Create draft").waitFor();
  await dialog.getByText(/3101/).first().waitFor();
  await dialog
    .getByText(/same module name/i)
    .first()
    .waitFor();
  await view("review");
  await btn("Back").click();
  assert.equal(await name.inputValue(), "retail");
  await btn("Review import").click();
  assert.deepEqual(await keys(), []);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("kimepop.service.")) {
        Storage.prototype.setItem = original;
        throw new DOMException("test", "QuotaExceededError");
      }
      return original.call(this, key, value);
    };
  });
  await btn("Create draft").click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: /storage/i })
    .waitFor();
  assert.deepEqual(await keys(), []);
  await btn("Create draft").click();
  await page.waitForURL(
    (url) => url.searchParams.has("service") && url.searchParams.get("view") === "overview",
  );
  await btn("Generate project").waitFor();
  assert.equal(await original(), before);
  const saved = await keys();
  assert.equal(saved.length, 1);
  const result = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), saved[0]);
  assert.equal(result.architecture.project.name, "Warehouse");
  assert.equal(result.architecture.services[1].owner, "Logistics");
  assert.equal(result.architecture.resources.at(-1).id, b.architecture.resources[0].id);
  assert.equal(result.modules.at(-1).service, "retail");
  assert.ok(!JSON.stringify(result).includes(".kimepop.json"));
  assert.deepEqual(
    posts.filter((v) => ["/apply", "/generate", "/review"].includes(v)),
    [],
  );
  await page.reload();
  const download = page.waitForEvent("download", { timeout: 100000 });
  await btn("Generate project").click();
  const zip = unzipSync(fs.readFileSync(await (await download).path()));
  const manifest = JSON.parse(Buffer.from(zip["inventory-api/services.json"]));
  assert.deepEqual(
    manifest.services.map((s) => [s.name, s.runtime, s.port]),
    [
      ["inventory-api", "go", 3100],
      ["retail", "node", 3101],
    ],
  );
  assert.ok(zip["inventory-api/services/inventory-api/internal/modules/product/product.spec.json"]);
  assert.ok(zip["inventory-api/services/retail/src/modules/product/product.spec.js"]);
  const { restored, root } = reopenZip(t, zip);
  assert.deepEqual(restored.architecture, result.architecture);
  const reopened = require("../../gui/project")(path.join(root, "services", a.name), [
    process.env.KIMEPOP_GO,
  ]).read().design;
  const product = reopened.modules.find((m) => m.name === "product");
  assert.equal(product.fields.find((f) => f.name === "categoryId").arg, "category");
  assert.equal(product.behavior.permissions.read, "stock:read");
  assert.deepEqual(product.behavior.transitions, a.modules[0].behavior.transitions);
  assert.deepEqual(errors, []);
});

if (process.env.KIMEPOP_GUI_TEST_GO)
  test(
    "the offline Go designer combines and exports two independent designs",
    { timeout: 120000 },
    async (t) => {
      const { page, btn, dialog, a, b, start, pick, errors } = await fixture(t, true);
      b.runtime = "go";
      b.name = "distribution";
      delete b.architecture;
      await start();
      await pick([
        ["stock.json", a],
        ["distribution.json", b],
      ]);
      await btn("Remove distribution.json").waitFor();
      await btn("Continue").press("Enter");
      await btn("Review import").press("Enter");
      await btn("Create draft", dialog).press("Enter");
      await page.waitForURL(
        (url) => url.searchParams.has("service") && url.searchParams.get("view") === "overview",
      );
      const download = page.waitForEvent("download", { timeout: 90000 });
      await btn("Generate project").click();
      const zip = unzipSync(fs.readFileSync(await (await download).path()));
      const manifest = JSON.parse(Buffer.from(zip["inventory-api/services.json"]));
      assert.deepEqual(
        manifest.services.map((s) => s.name),
        ["inventory-api", "distribution"],
      );
      assert.ok(zip["inventory-api/services/distribution/internal/modules/product/product.spec.json"]);
      const { restored } = reopenZip(t, zip);
      assert.equal(restored.architecture.requirements[0].id, "SR1");
      assert.deepEqual(errors, []);
    },
  );

test("combine designs recovers a rejected upload, switches IAM ownership explicitly and cancels without a write", async (t) => {
  const { page, btn, dialog, a, b, start, pick, keys, errors } = await fixture(t);
  b.name = "vendors";
  b.iam = "embedded";
  b.modules[0].name = "supplierOrder";
  delete b.architecture;
  await start();
  await pick([
    ["stock.json", a],
    ["invalid.json", "{bad"],
    ["accounts.json", b],
  ]);
  await dialog
    .getByRole("alert")
    .filter({ hasText: /valid JSON/i })
    .waitFor();
  await btn("Remove accounts.json").waitFor();
  await btn("Remove stock.json").click();
  await pick([["stock.json", a]]);
  await btn("Remove stock.json").waitFor();
  await btn("Use stock.json as primary").click();
  await btn("Continue").click();
  await btn("Review import").click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: /identity.*primary/i })
    .waitFor();
  await btn("Back").click();
  await btn("Use accounts.json as primary").click();
  await btn("Continue").click();
  await btn("Review import").click();
  await btn("Create draft").waitFor();
  await dialog
    .getByText(/identity.*vendors/i)
    .first()
    .waitFor();
  await btn("Cancel", dialog).click();
  await btn("Discard changes").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await btn("Combine designs").evaluate((b) => document.activeElement === b), true);
  assert.deepEqual(await keys(), []);
  assert.deepEqual(errors, []);
});
