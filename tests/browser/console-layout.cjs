// Render the actual tool catalogue and trusted synthetic Go project at every
// shell breakpoint. Only measured geometry and stable control names are saved.
const { browserType } = require("./fixture-engine.cjs");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const setup = require("../workspace-fixture.cjs");

function measure() {
  const issues = new Set();
  const visible = (n) => n.clientWidth && n.clientHeight;
  let headers = 0,
    pairs = 0;
  const describe = (s) => s.id || s.className || s.tagName;
  if (innerWidth < Math.max(document.body.scrollWidth, document.documentElement.scrollWidth))
    issues.add("document overflow");
  const checkEqual = (controls) => {
    for (let i = 0; i < controls.length; i++)
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i],
          b = controls[j],
          ar = a.getBoundingClientRect(),
          br = b.getBoundingClientRect();
        if (Math.min(ar.bottom, br.bottom) <= Math.max(ar.top, br.top)) continue;
        if (Math.min(ar.right, br.right) > Math.max(ar.left, br.left)) continue;
        pairs++;
        if (ar.height !== br.height)
          issues.add("height " + describe(a.parentElement) + " " + ar.height + "/" + br.height);
      }
  };
  const heading = document.querySelector("#heading");
  const right = heading?.lastElementChild;
  if (
    right &&
    right !== heading.firstElementChild &&
    getComputedStyle(heading).display === "grid" &&
    heading.children.length === 2 &&
    right.clientWidth < heading.clientWidth - 1
  )
    issues.add("page toolbar empty track");
  for (const item of document.querySelectorAll(
    "section,section>header,.console-actions,.tools,.views,.switch,.diagram-tools,.actions,footer,.service-list,.console-header,.ops-actions,.data-controls,.admin-actions,.rule-pair",
  )) {
    if (!visible(item)) continue;
    const css = getComputedStyle(item);
    if (
      new Set([css.borderTopWidth, css.borderLeftWidth, css.borderBottomWidth, css.borderRightWidth]).size > 1
    )
      issues.add("perimeter " + describe(item));
    if (item.tagName === "SECTION" && !item.textContent.trim()) issues.add("empty panel " + describe(item));
    if (item.tagName === "HEADER") {
      const title = item.querySelector("h2"),
        action = item.lastElementChild;
      if (!title || !visible(title)) continue;
      headers++;
      const h = item.getBoundingClientRect(),
        a = title.getBoundingClientRect();
      if (Math.abs(h.width - item.parentElement.clientWidth) > 1)
        issues.add("divider width " + describe(item));
      if (!action || action === title || !visible(action) || action.contains(title)) continue;
      const b = action.getBoundingClientRect();
      if (b.top >= a.bottom - 0.5) {
        const available = item.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
        if (b.width + 1 < available) issues.add("partial header row " + describe(action));
      } else if (Math.abs((a.top + a.bottom - b.top - b.bottom) / 2) > 1)
        issues.add("header alignment " + describe(action));
    }
    const peers = [
      ...item.querySelectorAll(
        ":scope>button,:scope>input,:scope>select,:scope>label.control>input,:scope>label.control>.picker",
      ),
    ].filter(visible);
    checkEqual(peers);
  }
  for (const table of document.querySelectorAll("table")) {
    if (!visible(table)) continue;
    const rows = [...table.querySelectorAll("tbody tr")].filter(visible);
    if (!rows.length || rows.some((r) => r.querySelector("[colspan]"))) continue;
    for (const th of table.querySelectorAll("thead th")) {
      if (!visible(th)) continue;
      const cells = rows.map((row) => row.cells[th.cellIndex]).filter((c) => c && visible(c));
      if (!cells.some((c) => c.textContent.trim() || c.querySelector("button,input,select,svg,textarea")))
        issues.add("empty table column " + th.cellIndex);
      if (th.scope !== "col") issues.add("column scope " + th.cellIndex);
    }
  }
  for (const svg of document.querySelectorAll("svg path"))
    if (!svg.getAttribute("d") || svg.getAttribute("d") === "undefined") issues.add("missing icon");
  return { headers, pairs, issues: [...issues] };
}

test(
  "all console routes maintain the app shell, control geometry and table headings across viewport modes",
  { timeout: 240000 },
  async (t) => {
    const { origin, read, request, pick } = await setup(t);
    const { session } = await request("/service", { name: "catalog", revision: (await read()).revision });
    const root = await pick();
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    await page.goto(origin + "/?view=console");
    await page.locator(".tool-directory").waitFor();
    const pages = await page
      .locator(".tool-directory [data-view]")
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.view));
    assert.ok(pages.includes("users") && pages.includes("reports") && pages.includes("releases"));
    const results = [];
    for (const route of ["workspace", "fields", "console", ...new Set(pages)]) {
      await page.goto(origin + "/?view=" + route + "#project=" + (route === "workspace" ? root : session));
      await page.locator("#module section").first().waitFor({ state: "attached" });
      assert.doesNotMatch(
        await page.locator("#module").innerText(),
        /Could not open this tool|Page unavailable/,
      );
      for (const [width, theme, forced] of [
        [1440, "light", false],
        [1050, "dark", false],
        [768, "dark", false],
        [320, "dark", false],
        [320, "light", true],
      ]) {
        await page.setViewportSize({ width, height: 925 });
        await page.emulateMedia({
          colorScheme: theme,
          forcedColors: forced ? "active" : "none",
          reducedMotion: "reduce",
        });
        await page.evaluate(async (width) => {
          document.documentElement.style.fontSize = width === 320 ? "200%" : "";
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, width);
        results.push({ route, width, theme, forced, ...(await page.evaluate(measure)) });
      }
    }
    if (process.env.KP_EVIDENCE)
      fs.writeFileSync(
        path.join(process.env.KP_EVIDENCE, "console-layout.json"),
        JSON.stringify(results, null, 2),
      );
    assert.deepEqual(errors, []);
    const issues = results.filter((r) => r.issues.length);
    assert.deepEqual(issues, []);
  },
);

test("one visible list option is in the tab order and searching preserves the prior selection", async (t) => {
  const gui = require("../../gui/server");
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 600 }, colorScheme: "dark" });
  page.setDefaultTimeout(4500);
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=fields");
  const picker = page.getByRole("button", { name: /^Type .* · / }).first();
  await picker.click();
  const tabbed = page.locator('.options [role=option][tabindex="0"]:visible');
  const selected = page.locator('.options [role=option][aria-selected="true"]');
  assert.equal(await tabbed.count(), 1);
  assert.equal(await tabbed.getAttribute("aria-selected"), "true");
  await page.keyboard.press("ArrowDown");
  assert.equal(await tabbed.getAttribute("aria-selected"), "false");
  assert.equal(await selected.count(), 1);
  await page.keyboard.press("Shift+Tab");
  const search = page.getByRole("textbox", { name: /Search Type/ });
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  await search.fill("country");
  await search.press("Tab");
  assert.equal(await tabbed.and(page.getByRole("option", { name: "country", exact: true })).count(), 1);
  assert.ok(await tabbed.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Escape");
  assert.ok(
    await picker.evaluate(
      (el) => el === document.activeElement && el.getAttribute("aria-expanded") === "false",
    ),
  );
  assert.match(await picker.innerText(), /string/);
});

test("the project toolbar and IAM navigation stay touch-sized on tablet and desktop", async (t) => {
  const host = await require("../../gui/server")({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 840 }, hasTouch: true });
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=console");
  await page.locator(".tool-directory").waitFor();
  for (const width of [1440, 1050, 910, 900, 768, 640, 480, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
    const navigation =
      width <= 900 ? page.getByRole("button", { name: "Project navigation", exact: true }) : null;
    const toolbar = await page
      .locator("#top button:visible")
      .evaluateAll((nodes) =>
        nodes.map((el) => [el.getAttribute("aria-label"), el.offsetWidth, el.offsetHeight]),
      );
    const small = toolbar.filter(([, w, h]) => w < 44 || h < 44);
    assert.deepEqual(small, [], "toolbar touch targets at " + width + "px " + JSON.stringify(small));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (navigation) await navigation.tap();
    const menu = page.getByRole("button", { name: "Identity & access (IAM)" });
    await menu.tap();
    const targets = await page
      .locator(".identity-nav button:visible")
      .evaluateAll((nodes) => nodes.map((node) => [node.offsetWidth, node.offsetHeight]));
    assert.equal(targets.length, 7);
    assert.ok(
      targets.every(([w, h]) => w >= 44 && h >= 44),
      "all IAM entries at " + width + "px",
    );
    await menu.tap();
    if (navigation) await page.keyboard.press("Escape");
  }
});
