// Use actual catalogue, navigation and map controls. Only the clipboard boundary is
// substituted, so local browser checks never replace the operator's clipboard.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");

async function launch(t, runtime = "go", { extra = 0, empty = false, workflow = false } = {}) {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const data = scenario();
  data.runtime = runtime;
  if (workflow) data.modules[0].statuses = ["draft", "active"];
  for (let i = 0; i < extra; i++) {
    data.modules.push({ ...structuredClone(data.modules[0]), name: "sample" + i });
  }
  data.architecture = architectureFor(data);
  if (empty) data.architecture.relations = [];
  const server = await host({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 1440, height: 920 },
    colorScheme: runtime === "go" ? "dark" : "light",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(value) {
          window.testCopy = value;
        },
      },
    });
  }, data);
  const b = (name, root = page) =>
    root.getByRole("button", { name, exact: typeof name === "string" }).first();
  const pick = async (label, value, root = page) => {
    await b(new RegExp("^" + label + " ·"), root).press("Enter");
    await page.getByRole("option", { name: value, exact: true }).first().press("Enter");
  };
  const viewport = async (width) => {
    await page.setViewportSize({ width, height: width === 320 ? 600 : 920 });
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
  };
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + name + ".png") });
  };
  const saved = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  const side = page.locator(".arch-side");
  const dialog = page.locator("dialog[open]").last();
  const params = () => new URL(page.url()).searchParams;
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=architecture");
  await b("Select alpha").waitFor();
  return { data, page, b, side, dialog, pick, viewport, shot, saved, params };
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " catalogue grouping, deep module lists and service routes keep the selected owner",
    async (t) => {
      const { data, page, b, side, dialog, pick, viewport, shot, saved, params } = await launch(t, runtime, {
        extra: 40,
      });
      const before = await saved();
      const alpha = data.architecture.services[0];
      const query = page.getByLabel("Search services and modules", { exact: true });
      await query.fill("alpha");
      await b("More results · 26").click();
      await b("alpha / sample39").press("Enter");
      await b("Open module sample39", side).waitFor();
      await b("Project catalogue").press("Enter");
      const filter = page.getByRole("searchbox", { name: "Find services and modules" });
      await filter.waitFor();
      await viewport(320);
      await filter.fill("absent-service");
      await b("Clear search").click();
      assert.equal(await filter.inputValue(), "");
      assert.ok(await filter.evaluate((el) => el === document.activeElement));
      await pick("Group services", "Logical domains");
      await filter.fill("sample39");
      const group = page.locator("details.catalogue-slice");
      assert.equal(await group.count(), 1);
      await group.locator("summary").press("Enter");
      assert.equal(await group.evaluate((el) => el.open), false);
      await group.locator("summary").click();
      assert.equal(await group.evaluate((el) => el.open), true);
      for (const width of [320, 768]) {
        await viewport(width);
        const summary = group.locator("summary");
        await summary.scrollIntoViewIfNeeded();
        await shot("catalogue-group-" + width);
        const line = await summary.evaluate((row) => {
          const text = document.createRange();
          text.selectNodeContents(row.querySelector("strong"));
          const centers = [...row.children].map((el) => {
            const { y, height } = el.getBoundingClientRect();
            return y + height / 2;
          });
          return {
            lines: text.getClientRects().length,
            offset: Math.max(...centers) - Math.min(...centers),
            overflow: row.scrollWidth - row.clientWidth,
          };
        });
        assert.equal(line.lines, 1, "Operations should fit beside its count and disclosure at " + width);
        assert.ok(line.offset <= 1 && line.overflow <= 1, "aligned group controls at " + width);
      }
      await b("Inspect alpha").click();
      await b("Copy ID for alpha", dialog).click();
      assert.equal(await page.evaluate(() => window.testCopy), alpha.id);
      assert.equal(await b("Inspect alpha / sample39", dialog).count(), 0);
      await b("Show more modules", dialog).press("Enter");
      assert.equal(await dialog.getByRole("button", { name: /^Inspect alpha \/ / }).count(), 65);
      await b("Inspect alpha / sample39", dialog).focus();
      await shot("catalogue-detail-768");
      await viewport(1440);
      await b("Show on map", dialog).click();
      await b("Open service", side).waitFor();
      assert.equal(params().get("node"), alpha.id);
      assert.equal(await page.locator(".arch-node.current .arch-select").innerText(), alpha.label);
      await pick("Directed path", "delta", side);
      assert.match(
        await side.innerText(),
        /alpha → beta · HTTP · place · Declared · beta → order.sent → delta · Event · Declared/,
      );
      await b("Service details", side).press("Enter");
      await dialog.getByText(/catalogue entry for alpha/).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await b("Select beta").press("Enter");
      for (const [label, view, param, value] of [
        ["Open schema", "schema", "memberId", data.architecture.services[1].id],
        ["Open service", "service", "owner", "beta"],
      ]) {
        await b(label, side).click();
        await page.waitForURL((url) => url.searchParams.get("view") === view);
        assert.equal(params().get(param), value);
        await page.goBack();
        await b("Open service", side).waitFor();
        assert.equal(await page.locator(".arch-node.current .arch-select").innerText(), "beta");
      }
      assert.equal(await saved(), before);
    },
  );
}

test("relationship filters separate proposal, unresolved and external evidence and recover an empty result", async (t) => {
  const { page, b, side, pick, shot, saved } = await launch(t);
  const before = await saved();
  const hits = () => side.getByRole("button", { name: / → / }).allTextContents();
  assert.equal((await hits()).length, 9);
  await pick("Kind", "HTTP", side);
  assert.equal((await hits()).length, 4);
  assert.ok((await hits()).every((text) => text.includes("HTTP")));
  await pick("Evidence", "Proposed", side);
  assert.deepEqual(await hits(), []);
  await b("Show all relationships", side).click();
  assert.equal((await hits()).length, 9);
  const external = side.getByRole("checkbox", { name: "External" });
  await external.uncheck();
  assert.equal((await hits()).length, 8);
  assert.ok((await hits()).every((text) => !text.includes("carrier")));
  await external.check();
  await pick("Evidence", "Unresolved", side);
  assert.equal((await hits()).length, 1);
  assert.match((await hits())[0], /member-5.*Missing contract.*Unresolved/);
  await pick("Evidence", "Proposed", side);
  assert.equal((await hits()).length, 1);
  assert.match((await hits())[0], /alpha.*member-6.*review.*Proposed/);
  await shot("evidence-1440");
  await b("Clear filters", side).press("Enter");
  assert.equal((await hits()).length, 9);
  assert.equal(await saved(), before);
});

test("personal layout actions center and size the current service without changing its contract", async (t) => {
  const { page, b, saved, dialog } = await launch(t);
  const before = await saved();
  const active = page.locator(".arch-node.current");
  const measure = () => active.evaluate((el) => [el.offsetWidth, el.offsetHeight]);
  await b("Select alpha").press("Enter");
  await b("Layout tools").click();
  await b("Center selection").press("Enter");
  await b("Fit selection").click();
  const original = await measure();
  await b("Wider").press("Enter");
  assert.equal((await measure())[0], original[0] + 40);
  await b("Narrower").click();
  assert.deepEqual(await measure(), original);
  await b("Collapse or expand").press("Enter");
  assert.ok((await measure())[1] < original[1]);
  await b("Collapse or expand").click();
  assert.deepEqual(await measure(), original);
  const snap = page.getByRole("checkbox", { name: "Snap", exact: true });
  await snap.check();
  await b("Layout tools").press("Enter");
  await b("Zoom out").press("Enter");
  assert.notEqual(await page.locator(".map-scale").first().innerText(), "100%");
  await b("Layout tools").press("Enter");
  await b("Reset zoom").click();
  assert.equal(await page.locator(".map-scale").first().innerText(), "100%");
  const position = () => active.evaluate((el) => [el.offsetLeft, el.offsetTop]);
  const originalPosition = await position();
  await b("Vertical layout").click();
  await b("Cancel", dialog).click();
  assert.deepEqual(await position(), originalPosition);
  await page.reload();
  await b("Layout tools").click();
  assert.ok(await snap.isChecked());
  assert.equal(await saved(), before);
});

test("an empty project map can save a proposed field mapping without promoting it to declared", async (t) => {
  const { page, b, side, dialog, data, pick, shot, saved } = await launch(t, "go", { empty: true });
  await b("Add dependency", side).click();
  await pick("Source", "alpha", dialog);
  await pick("Target", "beta", dialog);
  await pick("Provider module", "entry", dialog);
  await pick("Mapped field", "rating", dialog);
  const proposed = dialog.getByRole("checkbox", { name: "Proposed contract" });
  assert.ok(await proposed.isChecked());
  await proposed.uncheck();
  await proposed.check();
  for (const [key, value] of Object.entries({
    "Contract or topic": "check",
    Version: "2",
    "HTTP method": "GET",
    "Operation path": "/lookup",
  }))
    await dialog.getByLabel(key, { exact: true }).fill(value);
  await shot("proposal-1440");
  await b("Save to draft", dialog).click();
  await dialog.waitFor({ state: "hidden" });
  const a = JSON.parse(await saved()).architecture;
  const owner = data.architecture.resources.find((m) => m.service === "beta" && m.name === "entry");
  assert.equal(a.relations.length, 1);
  const [r] = a.relations;
  assert.equal(r.resource, owner.id);
  assert.equal(r.field, owner.fields.rating);
  assert.equal(r.proposal, true);
  assert.equal(r.from, a.services[0].id);
  assert.equal(r.to, a.services[1].id);
  assert.equal(r.version, "2");
  assert.equal(r.contract, "check");
  assert.equal(r.method, "GET");
  assert.equal(r.path, "/lookup");
  await page.reload();
  await b(/alpha → beta · HTTP · check · Proposed/).waitFor();
  assert.deepEqual(JSON.parse(await saved()).architecture.relations, a.relations);
});

test("the catalogue keeps a saved requirement when removal is cancelled, including after reload", async (t) => {
  const { page, b, dialog, pick, saved } = await launch(t, "node");
  await b("Project catalogue").press("Enter");
  await b("Documentation").click();
  await b("Open requirements").click();
  await b("Add requirement").click();
  for (const [key, value] of Object.entries({
    "Requirement ID": "CAT-013",
    Owner: "Inventory",
    "Acceptance criteria": "Keep records synchronized.",
  }))
    await dialog.getByLabel(key, { exact: true }).fill(value);
  await pick("Service", "alpha", dialog);
  await b("Save requirement", dialog).press("Enter");
  const search = page.getByRole("searchbox", { name: "Find requirements" });
  await search.fill("No matching criteria");
  await b("Clear search").click();
  assert.equal(await search.inputValue(), "");
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  await b("Copy ID for CAT-013").click();
  assert.equal(await page.evaluate(() => window.testCopy), "CAT-013");
  const before = JSON.parse(await saved()).architecture.requirements;
  assert.equal(before.length, 1);
  assert.equal(before[0].service, "alpha");
  await b("Remove CAT-013").click();
  assert.match(await dialog.innerText(), /CAT-013/);
  await b("Cancel", dialog).press("Enter");
  await page.reload();
  await b("Edit CAT-013").waitFor();
  assert.deepEqual(JSON.parse(await saved()).architecture.requirements, before);
});

test("a failed catalogue load offers the project map without losing the current design", async (t) => {
  const { page, b, saved, params } = await launch(t);
  const original = await saved();
  await page.route(/\/project-catalogue\.js(\?|$)/, (route) => route.abort(), { times: 1 });
  await b("Project catalogue").click();
  await b("Open project map").click();
  await b("Select alpha").waitFor();
  assert.equal(params().get("view"), "architecture");
  assert.equal(params().has("catalogue"), false);
  assert.equal(await saved(), original);
});

test("parallel contracts preserve direction and prefill only the selected service pair for delivery", async (t) => {
  const { page, b, side, dialog, saved } = await launch(t, "node", { workflow: true });
  const original = await saved();
  for (const owner of ["alpha", "beta"]) {
    await page.locator(".arch-chip").filter({ hasText: "×2" }).first().press("Enter");
    await b("alpha → beta · HTTP · reserve · Declared", dialog).press("Enter");
    if (owner === "alpha") {
      await b("Configure delivery", side).click();
      await b("Source service · alpha", dialog).waitFor();
      await b("Target service · beta", dialog).waitFor();
      await b("Cancel", dialog).click();
    }
    await b(owner, side).press("Enter");
    await page
      .locator(".arch-node.current")
      .getByRole("button", { name: "Select " + owner, exact: true })
      .waitFor();
  }
  await page.getByLabel("Search services and modules", { exact: true }).fill("alpha / entry");
  await b("alpha / entry").press("Enter");
  await b("Transition deliveries", side).click();
  await dialog.getByText("alpha.entry", { exact: true }).waitFor();
  assert.match(await dialog.innerText(), /Save allowed transitions/);
  await page.keyboard.press("Escape");
  assert.equal(await saved(), original);
});

test("positions saved to the project omit personal sizes and a second review needs no write", async (t) => {
  const { page, b, dialog, saved } = await launch(t);
  const initial = JSON.parse(await saved());
  await b("Move alpha").press("Shift+ArrowRight");
  await b("Layout tools").click();
  await b("Save project layout").click();
  const confirm = b(/^Save [0-9]+ positions?$/, dialog);
  await confirm.click();
  await dialog.waitFor({ state: "hidden" });
  const updated = JSON.parse(await saved());
  assert.equal(updated.architecture.services.length, initial.architecture.services.length);
  assert.notEqual(initial.architecture.services[0].x, updated.architecture.services[0].x);
  const normalized = structuredClone(updated);
  for (const [i, s] of normalized.architecture.services.entries()) {
    s.x = initial.architecture.services[i].x;
    s.y = initial.architecture.services[i].y;
  }
  assert.deepEqual(normalized, initial);
  await page.reload();
  await b("Select alpha").waitFor();
  await b("Layout tools").click();
  await b("Save project layout").click();
  await b("Done", dialog).click();
  assert.deepEqual(JSON.parse(await saved()), updated);
});

test("removing a portable environment requires a named review and keeps the other owner", async (t) => {
  const { page, b, saved } = await launch(t);
  const initial = JSON.parse(await saved()).architecture;
  const editor = page.getByRole("dialog", { name: "Portable setup" });
  const include = editor.getByRole("checkbox", { name: "Include Development" });
  await b("Project catalogue").click();
  await b("Inspect beta").press("Enter");
  await b("Edit setup").click();
  await include.check();
  await b("Save setup", editor).press("Enter");
  await editor.waitFor({ state: "hidden" });
  const changed = JSON.parse(await saved()).architecture;
  assert.equal(changed.services[1].setup.environments[0].name, "development");
  assert.deepEqual(changed.services[0], initial.services[0]);
  await page.reload();
  await b("Inspect beta").click();
  await b("Edit setup").click();
  await include.uncheck();
  await b("Save setup", editor).click();
  const confirm = page.getByRole("dialog", { name: "Remove 1 environment?" });
  assert.match(await confirm.innerText(), /beta · Development/);
  assert.deepEqual(JSON.parse(await saved()).architecture, changed);
  await b("Remove 1 environment", confirm).press("Enter");
  await editor.waitFor({ state: "hidden" });
  await page.reload();
  await b("Inspect beta").waitFor();
  assert.deepEqual(JSON.parse(await saved()).architecture, initial);
});

test("clearing a layout in another tab during comparison blocks stale replacement", async (t) => {
  const { page, b, saved } = await launch(t);
  const original = await saved();
  const other = await page.context().newPage();
  await other.goto(page.url());
  await b("Fit all", other).click();
  await page.bringToFront();
  const target = (root) => root.locator(".map-viewport article").first().locator(".map-resize");
  await target(page).click();
  const form = page.locator(".map-size-dialog");
  await form.getByLabel("Width (px)", { exact: true }).fill("389");
  await target(other).press("ArrowRight");
  const key = await other.evaluate(() =>
    Object.keys(localStorage).find((k) => k.startsWith("kimepop.camera.1.architecture.")),
  );
  assert.ok(key);
  const position = () => page.evaluate((k) => localStorage.getItem(k), key);
  const remote = await position();
  await b("Apply size", form).click();
  const compare = b("Compare layouts");
  await compare.click();
  const review = page.getByRole("dialog", { name: "Compare layouts" });
  assert.equal(await position(), remote);
  // Simulate a user clearing browser site preferences, scoped to this synthetic camera only.
  await other.evaluate((k) => localStorage.removeItem(k), key);
  await b("Replace saved layout", review).click();
  await review.getByText(/layout was cleared/).waitFor();
  assert.equal(await b("Replace saved layout", review).count(), 0);
  await b("Close comparison", review).press("Enter");
  await review.waitFor({ state: "hidden" });
  assert.ok(await compare.evaluate((e) => e === document.activeElement));
  assert.equal(await position(), null);
  assert.equal(await saved(), original);
});
