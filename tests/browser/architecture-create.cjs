const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");
const gui = require("../../gui/server");

async function useBrowser(t) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(8000);
  const b = (name, root = page.locator("#editor")) => root.getByRole("button", { name, exact: true }).first();
  const start = async () => {
    const btn = b("Create service", page.locator(".architecture-stage"));
    await page.locator(".architecture-stage").waitFor();
    assert.equal(await btn.count(), 1, "create from the project map");
    await btn.press("Enter");
    await page.getByLabel("Service name", { exact: true }).waitFor();
  };
  const details = async () => {
    await page.getByLabel("Service name", { exact: true }).fill("shipping");
    await page.getByLabel("First module", { exact: true }).fill("parcel");
    await b("Continue").press("Enter");
  };
  const cap = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "create-" + name + ".png") });
  };
  return { page, b, start, details, cap };
}

test("a new service can be reviewed from Architecture and reopened on the right card", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const before = scenario();
  const server = await gui({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const { page, b, start, details, cap } = await useBrowser(t);
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, before);
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=architecture");
  await start();
  await b("Cancel").click();
  await page.locator(".architecture-stage").waitFor();
  await page.waitForFunction(() => document.activeElement?.innerText?.trim() === "Create service");
  assert.deepEqual((await read()).architecture, before.architecture);
  await start();
  await details();
  await b("Review service").click();
  assert.deepEqual((await read()).architecture, before.architecture);
  assert.equal((await page.locator("form [role=alert]").allTextContents()).join(""), "");
  await b("Create service", page.locator("form")).click();
  await page.locator(".architecture-stage").waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Select shipping");
  await cap("shipping-on-map");
  const now = await read();
  const node = now.architecture.services.find((n) => n.name === "shipping");
  assert.ok(node);
  assert.equal(new URL(page.url()).searchParams.get("node"), node.id);
  assert.deepEqual(now.architecture.project, before.architecture.project);
  assert.equal(now.architecture.services.length, before.architecture.services.length + 1);
  assert.equal(now.modules.filter((m) => m.name === "parcel" && m.service === "shipping").length, 1);
  assert.deepEqual(now.architecture.relations, before.architecture.relations);
  await page.reload();
  await b("Select shipping").waitFor();
  assert.deepEqual((await read()).architecture, now.architecture);
});

test(
  "source creation on the map uses reviewed files and returns to a saved new identity",
  { timeout: 150000 },
  async (t) => {
    const { origin, root, pick, read, review, apply, request } = await setup(t, "node");
    const base = await read();
    const { architecture } = await request("/architecture", { revision: base.revision });
    await apply(await review(base, { operation: "architecture", architecture }));
    const { page, b, start, details, cap } = await useBrowser(t);
    await page.goto(origin + "/?view=workspace&map=architecture#project=" + (await pick()));
    await start();
    await details();
    await b("Review service").click();
    await b("Create shipping").waitFor({ timeout: 35000 });
    assert.ok(!fs.existsSync(path.join(root, "services", "shipping")));
    assert.deepEqual((await read()).architecture, architecture);
    const dlg = page.locator("dialog[open]").last();
    await b("Create shipping").click({ timeout: 35000 });
    await b("Done", dlg).waitFor({ timeout: 35000 });
    await b("Done", dlg).click();
    await page.locator(".architecture-stage").waitFor();
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "Select shipping",
    );
    const saved = await read();
    const service = saved.architecture.services.find((s) => s.name === "shipping");
    assert.equal(service.id, new URL(page.url()).searchParams.get("node"));
    assert.equal(saved.architectureDrift, false);
    assert.equal(saved.architecture.project.id, architecture.project.id);
    await cap("shipping-in-source");
    await page.reload();
    await b("Select shipping").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("node"), service.id);
  },
);

test(
  "legacy map preserves a repeated module name, draft guard and map return",
  { timeout: 150000 },
  async (t) => {
    const { origin, pick, read } = await setup(t, "node");
    const { page, b, start, cap } = await useBrowser(t);
    await page.goto(origin + "/?view=workspace&map=architecture#project=" + (await pick()));
    await start();
    await b("Cancel").click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Create service");
    await start();
    const name = page.getByLabel("Service name", { exact: true });
    const field = page.getByLabel("First module", { exact: true });
    await name.fill("repairs");
    await field.fill("product");
    await b("Cancel").click();
    const dlg = page.locator("dialog[open]").last();
    await b("Keep editing", dlg).click();
    assert.equal(await name.inputValue(), "repairs");
    assert.equal(await field.inputValue(), "product");
    await b("Continue").click();
    assert.equal(
      await page
        .locator("form [role=alert]")
        .allTextContents()
        .then((items) => items.join("")),
      "",
    );
    await b("Review service").click();
    await b("Create repairs").waitFor({ timeout: 35000 });
    assert.ok(!(await read()).architecture);
    await b("Create repairs").click({ timeout: 35000 });
    await b("Done", dlg).waitFor({ timeout: 35000 });
    await b("Done", dlg).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Select repairs");
    await cap("repeat-in-workspace");
    const data = await read();
    const result = data.architecture.resources.filter((r) => r.name === "product");
    assert.equal(new Set(result.map((r) => r.id)).size, 2);
    assert.deepEqual(result.map((r) => r.service).sort(), ["catalog", "repairs"]);
  },
);
