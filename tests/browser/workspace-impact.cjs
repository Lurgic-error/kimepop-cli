const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const project = require("../../gui/project");

async function create(t, runtime) {
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const { field } = await import("../../gui/web/design.mjs");
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const d = {
    version: 1,
    name: "orders",
    database: "postgres",
    nodeDatabase: "postgres",
    enterprise: false,
    runtime,
    modules: [
      {
        name: "entry",
        domain: "",
        fields: [field("reference", "string"), field("rating", "integer")],
        statuses: [],
      },
      {
        name: "entry",
        service: "planning",
        domain: "",
        statuses: [],
        fields: [
          field("label", "string", true),
          field("rating", "integer"),
          {
            ...field("items", "object"),
            array: true,
            properties: [
              field("size", "integer"),
              { ...field("billing", "object"), properties: [field("zone", "string")] },
            ],
          },
        ],
        behavior: { indexes: [{ fields: { rating: -1, label: 1 }, options: { unique: true } }] },
      },
    ],
  };
  const a = (d.architecture = architectureFor(d));
  const provider = a.resources.find((m) => m.service === "planning");
  a.relations = [
    {
      ...scenario().architecture.relations[0],
      contract: "previewTotals",
      from: a.services[0].id,
      to: a.services[1].id,
      resource: provider.id,
      field: provider.fields.rating,
    },
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-impact-source-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(dir, "settings");
  t.after(() =>
    old === undefined ? delete process.env.KIMEPOP_GUI_HOME : (process.env.KIMEPOP_GUI_HOME = old),
  );
  const root = path.join(dir, d.name);
  const server = await host({ port: 0, chooseFolder: async () => root });
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1807, height: 1315 },
    reducedMotion: "reduce",
    colorScheme: runtime === "go" ? "dark" : "light",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(9000);
  const b = (name, ctx = page) => ctx.getByRole("button", { name, exact: typeof name === "string" }).first();
  const side = page.getByRole("complementary", { name: "Architecture inspector" });
  const dialog = page.locator("dialog[open]").last();
  const cap = async (label) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, runtime + "-source-" + label + ".png"),
      });
  };
  await page.addInitScript((d) => {
    if (!location.hash && !localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, d);
  await page.goto(origin + "/?view=architecture");
  await b("Select planning").waitFor();
  const download = page.waitForEvent("download", { timeout: 120000 });
  await b("Generate project").click();
  const archive = unzipSync(fs.readFileSync(await (await download).path()));
  for (const [name, content] of Object.entries(archive)) {
    const file = path.resolve(dir, name);
    assert.ok(file.startsWith(root + path.sep));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  const revision = () =>
    ["orders", "planning"].map((s) => project.workspaceSummary(path.join(root, "services", s)).revision);
  const initial = revision();
  const manifest = fs.readFileSync(path.join(root, "project.kimepop.json"));
  const clean = () => {
    assert.deepEqual(revision(), initial);
    assert.deepEqual(fs.readFileSync(path.join(root, "project.kimepop.json")), manifest);
  };
  const choice = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
  assert.equal(choice.status(), 200);
  const { session } = await choice.json();
  await page.goto(origin + "/?view=workspace&map=architecture#project=" + session);
  const search = page.getByLabel("Search services and modules", { exact: true });
  await b("Select orders").waitFor();
  // The source map is the same personal canvas. Neither manipulating it nor
  // navigating back through a contract is a write to a service or its manifest.
  const card = page.locator('article[aria-label="orders"]');
  const bounds = () => card.evaluate((n) => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]);
  const [x, y, width, height] = await bounds();
  await b("Move orders").press("Shift+ArrowDown");
  await b("Resize orders").press("ArrowRight");
  await b("Resize orders").press("ArrowDown");
  assert.deepEqual(await bounds(), [x, y + 16, width + 16, height + 16]);
  await cap("arranged");
  clean();
  await b("Inspector").press("Enter");
  await search.fill("planning");
  await search.press("Enter");
  await page.locator(".arch-node.current").getByRole("button", { name: "Select planning" }).waitFor();
  assert.equal(await search.inputValue(), "", "the new page must not inherit a previous search");
  assert.equal(await b("Inspector").getAttribute("aria-expanded"), "true");
  await page.goBack();
  await page.locator(".arch-node.current").waitFor({ state: "detached" });
  await b("Select orders").waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Search services and modules");
  assert.equal(await search.inputValue(), "planning");
  assert.equal(await b("Inspector").getAttribute("aria-expanded"), "false");
  assert.deepEqual(await bounds(), [x, y + 16, width + 16, height + 16]);
  clean();
  // Both services have an entry module. Resolve the chosen one by its
  // persisted resource and owner, then return to the exact inspector row.
  await search.fill("planning / entry");
  await page.getByRole("button", { name: "planning / entry", exact: true }).click();
  const inspect = b("Open module entry", side);
  await inspect.waitFor({ timeout: 30000 });
  assert.equal(new URL(page.url()).searchParams.get("resource"), provider.id);
  await cap("selected-module");
  await inspect.press("Enter");
  await b("Edit fields").waitFor({ timeout: 30000 });
  assert.equal(new URL(page.url()).searchParams.get("module"), "entry");
  assert.match(await page.locator("#editor").innerText(), /label/);
  await page.goBack();
  await inspect.waitFor({ timeout: 30000 });
  assert.equal(new URL(page.url()).searchParams.get("resource"), provider.id);
  assert.ok(await inspect.evaluate(n => document.activeElement === n), "Return to the selected module");
  await page.goBack();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Search services and modules");
  assert.equal(await search.inputValue(), "planning / entry");
  await b("Inspector").press("Enter");
  clean();
  const filter = side.getByLabel("Filter relationships");
  await filter.fill("previewTotals");
  await b(/HTTP · previewTotals/, side).press("Enter");
  await b("Contract impact", side).press("Enter");
  await side.getByRole("heading", { name: "planning / entry.rating", exact: true }).waitFor();
  return { page, b, side, dialog, cap, clean, filter, a, provider };
}

for (const runtime of ["go", "node"])
  test(
    runtime +
      " workspace traces a contract into a repeated module, compares a proposed edit and restores the original impact view",
    { timeout: 180000 },
    async (t) => {
      const { page, b, side, dialog, cap, clean, filter, a, provider } = await create(t, runtime);
      const act = async (control) => (runtime === "go" ? control.press("Enter") : control.click());
      const impact = side.locator(".impact-evidence");
      assert.match(await impact.innerText(), /orders · previewTotals/);
      assert.match(await side.innerText(), /Unique index · rating descending → label ascending/);
      const params = new URL(page.url()).searchParams;
      assert.equal(params.get("resource"), provider.id);
      assert.equal(params.get("property"), provider.fields.rating);
      assert.equal(params.get("node"), a.services[1].id);
      await cap("impact");
      await act(b("Open entry.rating", side));
      await b("Edit entry.rating").waitFor({ timeout: 30000 });
      const q = new URL(page.url()).searchParams;
      assert.equal(q.get("focusName"), "rating");
      assert.equal(await page.locator(".diagram article").count(), 1);
      await act(b("Edit entry.rating"));
      await act(b("Advanced settings"));
      await dialog.getByText("Indexed", { exact: true }).click();
      await act(b("Apply settings"));
      await act(b("Done"));
      const inspect = async () => {
        const query = page.getByLabel("Search schema", { exact: true });
        await query.fill("entry.rating");
        await query.press("Enter");
        await act(b("Inspect selection"));
        await dialog
          .getByText(/entry\.rating/)
          .first()
          .waitFor();
      };
      await inspect();
      await act(b("Changes"));
      assert.match(await dialog.innerText(), /Indexed/);
      await act(b("Generated code"));
      const result = dialog
        .getByText(/^(Proposed declaration|This declaration is protected)/)
        .first()
        .or(dialog.getByRole("alert").first())
        .first();
      await result.waitFor({ timeout: 60000 });
      if ((await result.innerText()) !== "Proposed declaration") await cap("preview-error");
      assert.equal(await result.innerText(), "Proposed declaration");
      assert.match(await dialog.innerText(), /index"?\s*:\s*true/);
      await cap("generated");
      await act(b("Migration plan"));
      await cap("plan");
      const plan = await dialog.innerText();
      assert.match(plan, /CREATE INDEX[^;]+rating/i);
      if (runtime === "node") {
        assert.match(plan, /SQL preview unavailable for logical field changes/);
        assert.match(plan, /No document operations changed for this selection/);
        assert.match(plan, /Unchanged[\s\S]*Add field · entry\.rating/);
      }
      await page.keyboard.press("Escape");
      if (runtime === "node") {
        const query = page.getByLabel("Search schema", { exact: true });
        await query.fill("entry");
        await query.press("Enter");
        await act(b("Inspect selection"));
        await act(b("Migration plan"));
        const unchanged = dialog.locator("details").filter({ hasText: "Unchanged operations" });
        const summary = unchanged.locator("summary");
        await summary.waitFor({ timeout: 30000 });
        assert.equal(await summary.locator("svg[aria-hidden=true]").count(), 1);
        assert.equal(await summary.evaluate((node) => getComputedStyle(node).listStyleType), "none");
        await summary.press("Enter");
        assert.match(await unchanged.innerText(), /Add field · entry\.rating/);
        await cap("unchanged");
        await summary.click();
        assert.equal(await unchanged.evaluate((node) => node.open), false);
        await page.keyboard.press("Escape");
      }
      await act(b("Review changes"));
      await b("Apply changes").waitFor({ timeout: 30000 });
      const code = dialog.locator(".schema-diff").first();
      assert.ok((await code.count()) > 0, "Review must offer a source comparison");
      await code.locator("..").locator("summary").first().press("Enter");
      assert.match(await code.innerText(), /rating|index/i);
      await cap("diff");
      await page.keyboard.press("Escape");
      await act(b("Undo"));
      await inspect();
      assert.equal(await dialog.getByText("Pending edit", { exact: true }).count(), 0);
      await page.keyboard.press("Escape");
      clean();
      await page.goBack();
      await side.getByRole("heading", { name: "planning / entry.rating", exact: true }).waitFor();
      await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Open entry.rating");
      assert.equal(await filter.inputValue(), "previewTotals");
      await page.goBack();
      await b("Contract impact", side).waitFor();
      assert.equal(await filter.inputValue(), "previewTotals");
      clean();
      await cap("restored");
      await act(b("Contract impact", side));
      await side.getByLabel("Search impact fields").fill("items.billing.zone");
      await act(b("Trace entry.items.billing.zone", side));
      await act(b("Open entry.items.billing.zone", side));
      await page.waitForFunction(
        () =>
          document.activeElement?.closest(".schema-inline") ||
          document.querySelector("#module p[role=alert]")?.textContent,
      );
      await cap("nested");
      assert.equal(await page.evaluate(() => document.activeElement.value), "zone");
      assert.equal(new URL(page.url()).searchParams.get("focusName"), "items.billing.zone");
      const target = await page.evaluate(() => document.activeElement.dataset.propertyPath);
      assert.match(target, /^\d+\.1$/);
      assert.equal(
        await page.locator('[data-property-path="' + target.split(".")[0] + '"]').inputValue(),
        "billing",
      );
      await page.keyboard.press("Escape");
      await b("Edit entry.items").waitFor();
      assert.equal(await page.locator(".schema-inline").count(), 0);
      clean();
      const bad = new URL(page.url());
      bad.searchParams.set("focusName", "items.billing.unknown");
      await page.goto(bad.href);
      await page.locator("#module [role=alert]").filter({hasText:/That field is unavailable/}).waitFor();
      assert.equal(await page.locator(".diagram article").count(), 0);
      clean();
    },
  );

for (const [map, runtime] of [
  ["architecture", "go"],
  ["impact", "node"],
]) {
  test(
    "source " + map + " handles Escape in the active canvas before leaving the workspace map",
    async (t) => {
      const { origin, pick, read } = await require("../workspace-fixture.cjs")(t, runtime);
      const initial = (await read()).revision;
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        colorScheme: runtime === "go" ? "dark" : "light",
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(10000);
      const url = origin + "/?view=workspace&map=" + map + "#project=" + (await pick());
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const enter = button("Enter full screen");
      const exit = button("Exit full screen");
      const tools = button("Layout tools");
      const search = page.getByLabel("Search services and modules", { exact: true });
      const results = page.locator(".map-results");
      const check = async (step, focus) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, map + "-source-esc-" + step + ".png"),
          });
        assert.equal(
          new URL(page.url()).searchParams.get("map"),
          map,
          step + " must stay on the same diagram",
        );
        assert.ok(await focus.evaluate((n) => document.activeElement === n), step + " should restore focus");
      };
      await page.goto(url);
      await button("Select catalog").waitFor();
      await enter.press("Enter");
      await exit.press("Escape");
      await check("full-screen", enter);
      assert.equal(await exit.count(), 0);
      await tools.press("Enter");
      await button("Reset zoom").press("Escape");
      await check("layout", tools);
      assert.equal(await tools.getAttribute("aria-expanded"), "false");
      await search.fill("cat");
      await results.waitFor();
      await search.press("Escape");
      await check("search", search);
      assert.ok(await results.isHidden());
      await enter.press("Escape");
      await button("Open catalog").waitFor();
      assert.equal(new URL(page.url()).searchParams.get("map"), null);
      assert.equal((await read()).revision, initial);
    },
  );
}
