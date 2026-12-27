const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const serve = require("../../gui/server");

async function dividers(dialog) {
  return dialog.evaluate(el => {
    const forced = matchMedia("(forced-colors: active)").matches;
    const visible = (tag, pseudo, edge) => {
      const bar = el.querySelector(":scope > " + tag);
      const line = getComputedStyle(bar, pseudo);
      if (!forced) return line.content === "none" && getComputedStyle(bar).boxShadow.includes("inset");
      // Compare the actual CSS sizes. clientWidth rounds a rem-based drawer.
      return line.content !== "none" && line.position === "absolute" &&
        line[edge] === "0px" && line.left === "0px" && line.right === "0px" && line.height === "1px" &&
        line.width === getComputedStyle(bar).width && line.pointerEvents === "none" &&
        line.backgroundColor !== getComputedStyle(el).backgroundColor &&
        line.backgroundColor !== "rgba(0, 0, 0, 0)" &&
        (!CSS.supports("forced-color-adjust", "none") || line.forcedColorAdjust === "none");
    };
    return {
      header: visible("header", "::after", "bottom"),
      ...(el.querySelector(":scope > footer") ? { footer: visible("footer", "::before", "top") } : {}),
    };
  });
}

async function fixture(runtime) {
  const { architectureFor, ownersOf, validateArchitecture } = await import("../../gui/web/project-model.mjs");
  const { connection } = await import("../../gui/web/project-links.mjs");
  const field = { name: "reference", type: "string", arg: "", required: true, array: false };
  const design = {
    version: 1, name: "orders", runtime, database: "sqlite", nodeDatabase: "sqlite", enterprise: false,
    modules: [
      { name: "order", domain: "", statuses: [], fields: [field] },
      { name: "invoice", service: "billing", domain: "", statuses: [], fields: [field] },
    ],
  };
  const a = design.architecture = architectureFor(design);
  const ctx = { a, services: ownersOf(design), modules: design.modules };
  // A reverse-direction link outside the filter and an enabled delivery
  // exercise the scope of a removal on the second page.
  for (let i = 0; i <= 42; i++) {
    a.integrations.push({
      ...(i ? connection(ctx, "billing", "orders") : connection(ctx, "orders", "billing")),
      id: i ? "dispatch-" + i : "other-link", trigger: "create", enabled: i === 1,
      mappings: [{ from: "reference", to: "reference", type: "string", required: true, transform: "copy" }],
    });
  }
  validateArchitecture(a, ctx.services, ctx.modules);
  return design;
}

for (const runtime of ["go", "node"]) test(runtime + " integration list preserves focus and removes one reviewed disabled link", async t => {
  const design = await fixture(runtime);
  const server = await serve({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const page = await browser.newPage({
    viewport: { width: runtime === "go" ? 1440 : 768, height: 900 },
    colorScheme: runtime === "go" ? "light" : "dark", reducedMotion: "reduce",
  });
  page.setDefaultTimeout(10000);
  const errors = [], writes = [];
  page.on("pageerror", err => errors.push(err.name));
  page.on("request", r => {
    if (r.method() !== "GET" || new URL(r.url()).origin !== origin) writes.push(r.method());
  });
  await page.addInitScript(d => {
    if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, design);
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).architecture);
  const b = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const list = page.getByRole("dialog", { name: "Integrations", exact: true });
  const search = list.getByRole("searchbox", { name: "Search integrations" });
  const row = id => list.locator(".link-section").filter({ has: b("Show " + id) });
  const focused = element => element.evaluate(el => el === document.activeElement);
  const capture = async name => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + name + ".png") });
  };
  await page.goto(origin + "/?view=architecture");
  await b("Integrations").press("Enter");
  await list.getByText("43 of 43 integrations", { exact: true }).waitFor();
  const original = await read();
  assert.equal(original.integrations.length, 43);
  await search.fill("unmatched");
  await list.getByText("No matching integrations.").waitFor();
  assert.ok(await b("Export contracts", list).isDisabled());
  await b("Clear search", list).click();
  assert.equal(await search.inputValue(), "");
  assert.ok(await focused(search));
  assert.ok(await b("Export contracts", list).isEnabled());
  await search.fill("Dispatch-");
  await list.getByText("42 of 43 integrations", { exact: true }).waitFor();
  const shown = list.getByRole("button", { name: /^Show dispatch-/ });
  assert.equal(await shown.count(), 40);
  assert.equal(await row("other-link").count(), 0);
  assert.equal(await b("Remove", row("dispatch-1")).count(), 0);
  await b("Show more integrations", list).press("Enter");
  const visibleIds = await shown.evaluateAll(links => links.map(link => link.getAttribute("aria-label").slice(5)));
  assert.deepEqual(visibleIds, original.integrations.slice(1).map(l => l.id));
  assert.equal(await b("Show more integrations", list).count(), 0);
  await capture("more");
  const expandedFocus = await focused(b("Show dispatch-41", list));

  const remove = b("Remove", row("dispatch-41"));
  const confirm = page.getByRole("dialog", { name: "Remove integration?", exact: true });
  await remove.click();
  await confirm.getByText("Remove 1 disabled integration from the design?", { exact: true }).waitFor();
  await confirm.getByText("dispatch-41", { exact: true }).waitFor();
  await confirm.getByText("billing.invoice → orders.order", { exact: true }).waitFor();
  assert.deepEqual(await dividers(confirm), { header: true, footer: true });
  await b("Cancel", confirm).press("Enter");
  await confirm.waitFor({ state: "hidden" });
  const cancelFocus = await focused(remove);
  assert.equal(await search.inputValue(), "Dispatch-");
  assert.equal(await shown.count(), 42);
  assert.deepEqual(await read(), original);
  if (runtime === "node") {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  } else {
    await page.emulateMedia({ forcedColors: "active" });
    if (browserType.name() === "chromium")
      assert.ok(await page.evaluate(() => matchMedia("(forced-colors: active)").matches));
  }
  await remove.click();
  await confirm.waitFor();
  await page.keyboard.press("Escape");
  await confirm.waitFor({ state: "hidden" });
  assert.ok(await focused(remove), "Escape should return to the same Remove action");
  assert.deepEqual(await read(), original);
  await capture("cancel");
  await remove.press("Space");
  await confirm.waitFor();
  await b("Remove integration", confirm).scrollIntoViewIfNeeded();
  await capture("review");
  const removal = await dividers(confirm);
  assert.ok(await confirm.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const [cancel, action] = await confirm.locator("footer button").evaluateAll(buttons =>
    buttons.map(({ offsetTop: top, offsetLeft: left, offsetHeight: height, offsetWidth: width }) =>
      ({ top, left, height, width })));
  if (action.top === cancel.top) assert.equal(action.height, cancel.height);
  else {
    assert.ok(action.top >= cancel.top + cancel.height);
    assert.equal(action.left, cancel.left);
    assert.equal(action.width, cancel.width);
  }
  await b("Remove integration", confirm).click();
  await list.waitFor({ state: "hidden" });
  const owner = original.services.find(service => service.name === "billing");
  const expected = { ...original, integrations: original.integrations.filter(l => l.id !== "dispatch-41") };
  const url = new URL(page.url());
  assert.equal(url.searchParams.get("projectId"), original.project.id);
  assert.equal(url.searchParams.get("node"), owner.id);
  assert.deepEqual(await read(), expected);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await b("Undo").click();
  assert.deepEqual(await read(), original);
  await b("Redo").click();
  assert.deepEqual(await read(), expected);
  await page.reload();
  await b("Integrations").click();
  await list.getByText("42 of 42 integrations", { exact: true }).waitFor();
  assert.deepEqual(await read(), expected);
  await search.fill("dispatch-41");
  await list.getByText("No matching integrations.").waitFor();
  const drawer = await dividers(list);
  await b("Close", list).click();
  // A second compact confirmation uses the same header and footer.
  await b("Move billing").press("Shift+ArrowRight");
  await b("Layout tools").click();
  await b("Save project layout").click();
  const layout = page.getByRole("dialog", { name: "Save project layout", exact: true });
  await layout.waitFor();
  await capture("layout");
  const position = await dividers(layout);
  await b("Cancel", layout).press("Enter");
  await layout.waitFor({ state: "hidden" });
  assert.deepEqual(await read(), expected);
  assert.deepEqual({ removal, position, drawer }, {
    removal: { header: true, footer: true }, position: { header: true, footer: true }, drawer: { header: true },
  });
  assert.deepEqual({ expandedFocus, cancelFocus }, { expandedFocus: true, cancelFocus: true });
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});
