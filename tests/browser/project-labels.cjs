const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const host = require("../../gui/server");
const fixture = require("../fixtures/project-record.cjs");
const { browserType } = require("./fixture-engine.cjs");

async function start(t, colorScheme) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 870 },
    reducedMotion: "reduce",
    colorScheme,
  });
  const errors = [];
  page.setDefaultTimeout(13000);
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  const button = (name, root = page) => root.getByRole("button", { name, exact: true }).first();
  const capture = async (name) => {
    assert.equal(
      await page.evaluate(() =>
        Math.max(
          0,
          document.documentElement.scrollWidth - innerWidth,
          document.querySelector("#editor").scrollWidth - document.querySelector("#editor").clientWidth,
        ),
      ),
      0,
    );
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "labels-" + name + ".png") });
  };
  return { page, button, capture };
}

test("Overview identifies a project independently from its services, with scoped catalogue status and search", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const d = scenario();
  const a = d.architecture;
  a.project.name = "Operations and finance";
  a.project.version = "2.4.1";
  const service = a.services.find((s) => s.name === "beta");
  service.label = "Revenue collection";
  service.owner = "Treasury";
  service.unit = "payments-cluster";
  service.archived = true;
  a.resources.find((r) => r.name === "entry" && r.service === service.name).archived = true;
  const server = await host({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const { page, button, capture } = await start(t, "light");
  await page.addInitScript((design) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(design));
  }, d);
  const base = "http://127.0.0.1:" + server.address().port + "/?view=";
  await page.goto(base + "overview");
  const heading = page.locator("#heading h1"),
    editor = page.locator("#editor");
  const beta = button("View service beta", editor);
  await beta.waitFor();
  assert.equal(await heading.innerText(), a.project.name);
  assert.match(await page.title(), /^Operations and finance · Kimepop/);
  assert.match(await page.locator("#heading").innerText(), /2\.4\.1/);
  assert.match(await beta.innerText(), /Revenue collection/);
  assert.match(await beta.innerText(), /Archived/);
  const archived = editor.locator('[data-return-key="module:beta:entry"]');
  await archived.waitFor();
  assert.match(await archived.innerText(), /Archived/);
  assert.equal(
    await editor
      .locator('[data-return-key^="module:"][data-return-key$=":entry"]')
      .filter({ hasText: "Archived" })
      .count(),
    1,
  );
  await capture("overview");
  await archived.press("Enter");
  await page.getByRole("heading", { name: "Module settings", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("memberId"), service.id);
  assert.match(await editor.innerText(), /Archived in catalogue/);
  await page.goBack();
  await archived.waitFor();
  await page.goto(base + "service-list");
  const search = page.getByPlaceholder("Search services");
  for (const term of ["Treasury", "payments-cluster", "Revenue collection", "Archived"]) {
    await search.fill(term);
    await beta.waitFor();
    assert.equal(await editor.locator(".wb-row.wb-owner").count(), 1);
  }
  await beta.press("Enter");
  await page.getByRole("heading", { name: "Service settings", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("owner"), service.name);
  assert.match(await editor.innerText(), /Archived in catalogue/);
  assert.match(await editor.innerText(), /Revenue collection/);
  assert.match(await editor.innerText(), /payments-cluster/);
  await capture("service");
  await page.goBack();
  await beta.waitFor();
  assert.equal(await search.inputValue(), "Archived");
  await page.waitForFunction(() => document.activeElement?.dataset.returnKey === "View service beta");
  await page.goto(base + "overview");
  await beta.waitFor();
  const visible = async (locator) => {
    await locator.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const inside = await locator.evaluate(async (el) => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = el.getBoundingClientRect();
      const root = document.querySelector("#editor").getBoundingClientRect();
      const x = rect.left + rect.width / 2,
        y = rect.top + rect.height / 2;
      return [
        rect.top >= root.top - 1 && rect.bottom <= root.bottom + 1,
        el.contains(document.elementFromPoint(x, y)),
        el.scrollWidth <= el.clientWidth + 1,
      ];
    });
    assert.deepEqual(
      inside,
      [true, true, true],
      "control fits inside the scroller and receives pointer input",
    );
  };
  for (const [width, size] of [
    [768, 100],
    [320, 200],
  ]) {
    await page.setViewportSize({ width, height: 710 });
    await page.emulateMedia({ colorScheme: "dark", forcedColors: width === 320 ? "active" : "none" });
    await page.evaluate((s) => (document.documentElement.style.fontSize = s + "%"), size);
    await visible(heading);
    await capture("project-" + width);
    await visible(beta);
    await capture("status-" + width);
  }
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).architecture),
    a,
  );
});

for (const runtime of ["go", "node"])
  test(
    runtime +
      " project details preserve the ID, description and service identities after a failed edit and reopen",
    async (t) => {
      const { scenario } = await import("../../examples/designer/scenario.mjs");
      const draft = scenario();
      draft.runtime = runtime;
      const initial = draft.architecture;
      const server = await host({ port: 0, chooseFolder: null });
      t.after(() => server.close());
      const { page, button, capture } = await start(t, runtime === "go" ? "light" : "dark");
      await page.addInitScript((design) => {
        if (!localStorage.getItem("kimepop.design.1"))
          localStorage.setItem("kimepop.design.1", JSON.stringify(design));
      }, draft);
      const saved = () =>
        page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).architecture);
      const base = "http://127.0.0.1:" + server.address().port + "/?view=";
      const dialog = page.getByRole("dialog", { name: "Project details", exact: true });
      const field = (name) => dialog.getByLabel(name, { exact: true });
      const details = {
        ...initial.project,
        name: "Revenue and permits",
        version: "3.1.1",
        description: "Manages permit fees and receipts.",
      };
      await page.goto(base + "architecture");
      await button("Project details").press("Enter");
      await field("Project name").fill(details.name);
      await field("Description").fill(details.description);
      await field("Release version").fill("");
      await button("Save details", dialog).click();
      const alert = dialog.getByRole("alert", { includeHidden: true });
      await alert.filter({ hasText: /version/i }).waitFor();
      assert.deepEqual((await saved()).project, initial.project);
      await field("Release version").fill(details.version);
      assert.equal(await alert.textContent(), "");
      await page.keyboard.press("Escape");
      await button("Keep editing").press("Enter");
      assert.equal(await field("Description").inputValue(), details.description);
      await capture(runtime + "-details");
      await button("Save details", dialog).press("Enter");
      await dialog.waitFor({ state: "hidden" });
      await page.goto(base + "overview");
      await button("View service beta", page.locator("#editor")).waitFor();
      assert.equal(await page.locator("#heading h1").innerText(), details.name);
      assert.match(await page.locator("#heading").innerText(), /Version 3\.1\.1/);
      const current = await saved();
      assert.deepEqual(current.project, details);
      assert.deepEqual(current.services, initial.services);
      assert.deepEqual(current.resources, initial.resources);
      await page.goto(base + "architecture");
      await button("Project details").click();
      assert.equal(await field("Project name").inputValue(), details.name);
      assert.equal(await field("Description").inputValue(), details.description);
      assert.equal(await field("Release version").inputValue(), details.version);
      await page.setViewportSize({ width: 768, height: 700 });
      await capture(runtime + "-details-tablet");
      const description = field("Description");
      const lines = await description.evaluate((el) => {
        const css = getComputedStyle(el);
        const height = el.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
        return Math.round(height / parseFloat(css.lineHeight));
      });
      assert.equal(lines, 3, "The three-row project note leaves space for the save action.");
      await page.setViewportSize({ width: 320, height: 620 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      for (const control of [description, button("Save details", dialog)]) {
        await control.focus();
        await control.scrollIntoViewIfNeeded();
        const hit = await control.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        });
        assert.ok(hit, "The current input and next action remain reachable.");
      }
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await capture(runtime + "-details-narrow");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    },
  );

for (const runtime of ["go", "node"])
  test(runtime + " saved project identity survives opening its original service", async (t) => {
    const { a, open, url, stored } = await fixture(t, runtime, true);
    await open();
    const { page, button, capture } = await start(t, runtime === "go" ? "dark" : "light");
    await page.goto(url("overview"));
    const service = a.services[0];
    const owner = button("View service " + service.name, page.locator("#editor"));
    await owner.waitFor();
    assert.equal(await page.locator("#heading h1").innerText(), a.project.name);
    assert.match(await owner.innerText(), /Local stock/);
    await capture(runtime + "-opened");
    await owner.click();
    await page.getByRole("heading", { name: "Service settings", exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("owner"), service.name);
    assert.match(await page.locator("#editor").innerText(), /Local stock/);
    assert.deepEqual(stored(), a);
  });
