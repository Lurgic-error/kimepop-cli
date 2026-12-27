const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
const linked = require("../workspace-links-fixture.cjs");
const button = (root, name) => root.getByRole("button", { name, exact: true });
const focused = (el) => el.evaluate((n) => n === document.activeElement);

async function visibleFocus(entry) {
  assert.ok(await focused(entry));
  const ring = await entry.evaluate((el) => {
    const css = getComputedStyle(el);
    const row = el.getBoundingClientRect();
    const panel = el.closest(".arch-side");
    const left = panel.getBoundingClientRect().left + panel.clientLeft;
    const outset = parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset);
    return {
      visible: el.matches(":focus-visible") && css.outlineStyle !== "none",
      fits: row.left - outset >= left - 1 && row.right + outset <= left + panel.clientWidth + 1,
    };
  });
  assert.ok(ring.visible, "The first new row must show keyboard focus");
  assert.ok(ring.fits, "The inspector must not clip either edge of the focus outline");
}

async function open(t, width) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    reducedMotion: "reduce",
    colorScheme: width === 320 ? "dark" : "light",
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  t.after(() => assert.deepEqual(errors, []));
  if (width === 320)
    await page.addInitScript(() =>
      document.addEventListener("DOMContentLoaded", () => (document.documentElement.style.fontSize = "200%")),
    );
  const side = page.getByRole("complementary", { name: "Architecture inspector" });
  const shot = async (name) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
  };
  return { page, side, shot };
}

async function draft(t, route, width) {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const { field } = await import("../../gui/web/design.mjs");
  const design = scenario(7);
  const order = design.modules.find((m) => m.name === "item1");
  for (let i = 1; i <= 42; i++) order.fields.push({ ...field("ref" + i, "ref"), arg: "item0" });
  const provider = design.modules.find((m) => m.service === "beta" && m.name === "entry");
  for (let i = 1; i <= 22; i++) {
    const value = field("extra" + i, "integer");
    if (i <= 6) value.options = { index: true };
    provider.fields.push(value);
  }
  const model = (design.architecture = architectureFor(design));
  const server = await gui({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const ui = await open(t, width);
  const { page } = ui;
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, design);
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=" + route);
  const unchanged = async () => {
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
    assert.deepEqual(saved.architecture, model);
    assert.deepEqual(saved.modules, design.modules);
  };
  return { ...ui, model, unchanged };
}

test("Module relationships reveal only the selected owner's references and restore the opened field", async (t) => {
  const { page, side, shot, model, unchanged } = await draft(t, "architecture&lens=modules", 320);
  const owner = model.services.find((s) => s.name === "alpha");
  const target = model.resources.find((m) => m.service === owner.name && m.name === "item1");
  await button(page, "Select alpha").press("Enter");
  const panel = side.locator(".arch-perspective");
  const rows = panel.locator("[data-return-key]");
  const more = button(panel, "Show more");
  await more.waitFor();
  assert.equal(await rows.count(), 40);
  await rows.last().focus();
  await page.keyboard.press(fullTab);
  assert.ok(await focused(more));
  await page.keyboard.press("Enter");
  const expected = ["itemId", ...Array.from({ length: 42 }, (_, i) => "ref" + (i + 1))];
  assert.deepEqual(
    await rows.allTextContents(),
    expected.map((k) => "alpha / item1." + k + " → item0"),
  );
  assert.equal(await more.count(), 0);
  const first = rows.nth(40);
  await visibleFocus(first);
  await shot("map-references");
  await first.press("Enter");
  await page.waitForURL(/view=schema/);
  const params = new URL(page.url()).searchParams;
  assert.equal(params.get("memberId"), owner.id);
  assert.equal(params.get("module"), "item1");
  assert.equal(params.get("focusField"), target.fields.ref40);
  await page.goBack();
  await rows.first().waitFor();
  assert.equal(await rows.count(), 43, "Back restores the expanded owner list");
  await page.waitForFunction(() => document.activeElement?.textContent === "alpha / item1.ref40 → item0");
  await button(page, "Select beta").click();
  await panel.getByText("No local references.", { exact: true }).waitFor();
  assert.equal(await rows.count(), 0);
  await unchanged();
});

test("Impact keeps the selected field, search and independent page sizes across Back", async (t) => {
  const { page, side, model, unchanged } = await draft(t, "impact", 768);
  await page.emulateMedia({ forcedColors: "active" });
  const provider = model.resources.find((m) => m.service === "beta" && m.name === "entry");
  await button(page, "Select beta").press("Enter");
  await button(side, "Trace module entry").press("Enter");
  await side.getByRole("heading", { name: "beta / entry", exact: true }).waitFor();
  const query = side.getByLabel("Search impact fields");
  await query.fill("entry.extra");
  const rows = side.getByRole("button", { name: /^Trace entry\.extra/ });
  const more = button(side, "Show more fields");
  assert.equal(await rows.count(), 20);
  assert.equal(await more.getAttribute("aria-description"), "20 of 22 shown");
  await more.press("Enter");
  assert.equal(await more.count(), 0);
  assert.deepEqual(
    await rows.allTextContents(),
    Array.from({ length: 22 }, (_, i) => "Trace entry.extra" + (i + 1)),
  );
  const first = button(side, "Trace entry.extra21");
  await visibleFocus(first);
  await first.press("Enter");
  await side.getByRole("heading", { name: "beta / entry.extra21", exact: true }).waitFor();
  const params = new URL(page.url()).searchParams;
  assert.equal(params.get("resource"), provider.id);
  assert.equal(params.get("property"), provider.fields.extra21);
  await page.goBack();
  await first.waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === "Trace entry.extra21");
  assert.equal(await query.inputValue(), "entry.extra");
  assert.equal(await rows.count(), 22);
  assert.equal(await button(side, "Show more indexes").getAttribute("aria-description"), "4 of 6 shown");
  await unchanged();
});

test("Impact expansion keeps keyboard focus on the first newly revealed index", async (t) => {
  const { page, side, shot, unchanged } = await draft(t, "impact", 320);
  await button(page, "Select beta").press("Enter");
  await button(side, "Trace module entry").press("Enter");
  const more = button(side, "Show more indexes");
  await more.waitFor();
  const indexes = side.getByText(/^Index · extra\d+ ascending$/);
  assert.equal(await indexes.count(), 4);
  await more.press("Enter");
  assert.deepEqual(
    await indexes.allTextContents(),
    Array.from({ length: 6 }, (_, i) => "Index · extra" + (i + 1) + " ascending"),
  );
  assert.equal(await more.count(), 0);
  await shot("map-indexes");
  assert.equal(
    await indexes.nth(4).evaluate((n) => n.previousElementSibling.textContent),
    "Index · extra4 ascending",
  );
  await visibleFocus(indexes.nth(4));
  await page.keyboard.press(fullTab);
  assert.ok(await focused(button(side, "Open entry")));
  assert.equal(await indexes.nth(4).evaluate((n) => n.tabIndex), -1);
  await unchanged();
});

test(
  "More readings keeps one sender snapshot and excludes disabled contracts",
  { timeout: 90000 },
  async (t) => {
    const { page, side, shot } = await open(t, 1440);
    const evidence = process.env.KP_EVIDENCE;
    const app = await linked(t, "node");
    if (evidence) process.env.KP_EVIDENCE = evidence;
    // The linked fixture isolates and restores this environment. No recipient
    // is started and the sender's database and counters begin empty.
    Object.assign(process.env, {
      DATABASE_URL: path.join(path.dirname(app.root), "orders.db"),
      AUTH_MODE: "jwt",
      JWT_SECRET: randomBytes(36).toString("hex"),
    });
    for (const args of [["create", "base"], ["apply"]])
      execFileSync(process.execPath, [require.resolve("../../bin/cli.js"), "migrate", ...args], {
        cwd: path.join(app.root, "services", "orders"),
        stdio: "pipe",
        timeout: 20000,
      });
    const { revision, architecture } = await app.request("/project");
    const [sample] = architecture.integrations;
    architecture.integrations = Array.from({ length: 43 }, (_, i) => ({
      ...sample,
      id: "reading-" + (i + 1),
      enabled: i !== 1,
      topic: "orders.created" + (i + 1),
    }));
    const review = await app.request("/review", {
      revision,
      task: "workspace",
      design: { operation: "architecture", architecture },
    });
    await app.request("/apply", { id: review.id });
    const saved = await app.request("/project");
    const { session } = await app.request("/service", { revision: saved.revision, name: "orders" });
    const sender = await app.request("/project", {}, 200, session);
    const operation = (action, data = {}) =>
      app.request("/operations", { action, revision: sender.revision, ...data }, 200, session);
    async function manage(action) {
      const id = randomUUID();
      await operation(action, { id, confirmed: true });
      for (let i = 0; i < 200; i++) {
        const run = (await operation("status")).runs.find((r) => r.id === id);
        if (run?.finished) return assert.equal(run.status, "Passed", action);
        await delay(100);
      }
      assert.fail(action + " did not finish");
    }
    const reads = [];
    page.on("response", (r) => {
      if (r.url() === app.origin + "/operations" && r.request().postDataJSON().action === "integrationStatus")
        reads.push(r.status());
    });
    await page.goto(app.origin + "/?view=workspace&map=architecture&lens=traffic#project=" + app.token);
    const panel = side.locator(".arch-traffic");
    const refresh = button(panel, "Refresh traffic");
    const groups = panel.locator(".traffic-reading");
    const more = button(panel, "More readings");
    await refresh.press("Enter");
    await more.waitFor();
    assert.equal(await panel.getByText(/Unavailable ·/).count(), 40);
    await manage("start");
    try {
      await refresh.press("Enter");
      await panel.getByText(/42 of 42 contracts reported/).waitFor();
      const checked = await panel.getByRole("status").innerText();
      assert.equal(await groups.count(), 40);
      await more.press("Enter");
      assert.equal(await more.count(), 0);
      const enabled = saved.architecture.integrations.filter((link) => link.enabled);
      assert.deepEqual(
        await groups.evaluateAll((rows) => rows.map((r) => r.getAttribute("aria-label"))),
        enabled.map((link) => link.id + " · v" + link.version),
      );
      assert.equal(await panel.getByText("0 attempts", { exact: true }).count(), 42);
      assert.equal(await panel.getByRole("status").innerText(), checked);
      assert.deepEqual(reads, [422, 200]);
      const first = button(panel, "Inspect " + enabled[40].id);
      await visibleFocus(first);
      await shot("map-readings");
      await first.press("Enter");
      const drawer = page.getByRole("dialog", { name: "Delivery activity" });
      await drawer.getByText(enabled[40].id + " · v1", { exact: true }).waitFor();
      await drawer.getByText("No attempts yet", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "detached" });
      assert.ok(await focused(first));
      await page.reload();
      await refresh.waitFor();
      assert.equal(await groups.count(), 0);
      assert.equal((await app.request("/project")).revision, saved.revision);
    } finally {
      await manage("stop");
    }
  },
);
