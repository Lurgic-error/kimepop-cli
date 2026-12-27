const { test } = require("node:test");
const assert = require("node:assert/strict");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

const routes = {
  overview: "inventory-api",
  projects: "Projects",
  "service-list": "Services",
  modules: "Modules",
  "service&owner=inventory-api": "inventory-api",
  "module&module=product": "product",
  "module-config&module=product": "product",
  "project-settings": "Project settings",
  "new-project": "New project",
  "create-module": "Add module",
  "create-service": "Create service",
};

// Real starter design. Measure the same rendered page through each breakpoint,
// including resizing without reloading an active form.
async function measure(text) {
  document.documentElement.style.fontSize = text + "%";
  await document.fonts.ready;
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const issues = new Set();
  const editor = document.querySelector("#editor"),
    rail = document.querySelector("#rail"),
    top = document.querySelector("#top");
  // Collapsed details can retain layout boxes and visible CSS on inputs
  // that the browser excludes from rendering and sequential focus.
  const visible = (el) => el?.clientWidth && el.clientHeight && el.checkVisibility({ visibilityProperty: true });
  const rect = (el) => el.getBoundingClientRect();
  const name = (el) => el.id || el.getAttribute("aria-label") || el.className || el.innerText.slice(0, 18);
  const frame = () => [top, rail, editor].map((n) => rect(n).toJSON());
  const before = JSON.stringify(frame());
  editor.scrollTo(500, editor.scrollHeight);
  rail.scrollTo(500, 500);
  window.scrollTo(500, 500);
  if (window.scrollX || window.scrollY || before !== JSON.stringify(frame())) issues.add("frame moved");
  if (editor.scrollLeft || rail.scrollLeft || rail.scrollTop) issues.add("unintended scrolling");
  if (
    editor.clientHeight < innerHeight / 2 ||
    editor.scrollHeight - editor.clientHeight - editor.scrollTop > 1
  )
    issues.add("main content unreachable");
  editor.scrollTo(0, 0);
  if (text === 100 && editor.clientWidth >= 750)
    for (const el of editor.querySelectorAll(".project-page > section > header > button"))
      if (visible(el) && rect(el).width > rect(el.parentElement).width * 0.4)
        issues.add(name(el) + " header action stretched on desktop");
  for (const el of document.querySelectorAll(
    "html,body,.workspace,#editor,#rail,#rail .module-links,#top,.project-page,#rail button,#top button,#editor button",
  )) {
    if (!visible(el)) continue;
    const dx = el.scrollWidth - el.clientWidth,
      dy = el.scrollHeight - el.clientHeight;
    if (dx > 1 || (el !== editor && dy > 1)) issues.add(name(el) + " overflow " + dx + "×" + dy);
  }
  if (!visible(rail) && !visible(top.querySelector(".mobile"))) issues.add("navigation hidden");
  for (const field of editor.querySelectorAll("#rc-singular, #rc-plural")) {
    if (!visible(field) || field.value) continue;
    const style = getComputedStyle(field);
    const available = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const hint = getComputedStyle(field, "::placeholder");
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = [hint.fontWeight, hint.fontSize, hint.fontFamily].join(" ");
    if (ctx.measureText(field.placeholder).width > available + 1) issues.add(name(field) + " hint clipped");
  }
  let pairs = 0;
  for (const group of document.querySelectorAll(
    "main,aside,section,header,footer,nav,form,button,input,select,#heading,.workspace,.module-links,.project-page,.tools,.wb-actions,.wb-list,.switch,.views,.control,.rc-pair,.pf-row",
  )) {
    if (!visible(group)) continue;
    const style = getComputedStyle(group);
    if (new Set(["Left", "Top", "Right", "Bottom"].map((side) => style["border" + side])).size > 1)
      issues.add("uneven borders on " + name(group));
    const peers = [
      ...group.querySelectorAll(
        ":scope>button,:scope>input,:scope>.tools>button,:scope>.control>:is(input,button,.switch),:scope>.wb-actions>button",
      ),
    ].filter(visible);
    for (let i = 0; i < peers.length; i++) {
      for (const other of peers.slice(i + 1)) {
        // Each toolbar also gets checked against its adjacent sibling controls.
        if (peers[i].parentElement === other.parentElement && other.parentElement !== group) continue;
        const a = rect(peers[i]),
          b = rect(other);
        if (Math.min(a.bottom, b.bottom) <= Math.max(a.top, b.top)) continue;
        if (Math.min(a.right, b.right) > Math.max(a.left, b.left)) continue;
        pairs++;
        if (a.height !== b.height) issues.add(name(group) + " heights " + a.height + "/" + b.height);
      }
    }
  }
  const elements = [...editor.querySelectorAll("*")];
  const targets = elements.flatMap((e, i) =>
    visible(e) && !e.disabled && e.tabIndex >= 0 ? [i] : [],
  );
  const names = targets.map((i) => elements[i].id).filter((id) => id === "rc-singular" || id === "rc-plural");
  return { issues: [...issues], pairs, targets, names };
}

async function tabThrough(page, targets) {
  await page.locator("#editor").focus();
  for (const target of targets) {
    await page.keyboard.press(fullTab);
    const issue = await page.evaluate(async (index) => {
      const editor = document.querySelector("#editor"),
        el = document.activeElement;
      if (el !== editor.querySelectorAll("*")[index]) return "unexpected tab order at control " + index;
      // WebKit can dispatch focus a frame before it scrolls the control into view.
      const initial = el.getBoundingClientRect();
      if (initial.bottom > innerHeight || initial.top < editor.getBoundingClientRect().top)
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const r = el.getBoundingClientRect(),
        area = editor.getBoundingClientRect();
      const x = (r.left + r.right) / 2,
        y = (r.top + r.bottom) / 2;
      const hit = document.elementFromPoint(x, y);
      if (
        x < area.left ||
        x > area.right ||
        y < area.top ||
        y > area.bottom ||
        (!el.contains(hit) && !el.closest("label")?.contains(hit)) ||
        editor.scrollLeft ||
        window.scrollX ||
        window.scrollY
      )
        return "unreachable " + (el.id || el.getAttribute("aria-label") || el.innerText.slice(0, 24));
    }, target);
    if (issue) return issue;
  }
}

test(
  "Starter project pages keep the frame fixed and controls aligned and reachable",
  { timeout: 90000 },
  async (t) => {
    const host = await gui({ port: "0", chooseFolder: null });
    t.after(() => host.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(4500);
    const failures = new Map();
    const report = (issue, context) => {
      if (!failures.has(issue)) failures.set(issue, context);
    };
    page.on("pageerror", (e) => report(e.name, page.url()));
    let pairs = 0,
      states = 0,
      tabs = 0;
    for (const [view, title] of Object.entries(routes)) {
      await page.goto("http://127.0.0.1:" + host.address().port + "/?view=" + view);
      await page.locator("#module .project-page > :first-child").waitFor();
      assert.equal(await page.locator("#heading h1").innerText(), title, view);
      for (const [width, height] of [
        [1440, 850],
        [1050, 768],
        [768, 900],
        [320, 480],
      ]) {
        await page.setViewportSize({ width, height });
        for (const [text, mode] of [
          [100, "light"],
          [200, "dark"],
          [200, "forced"],
        ]) {
          await page.emulateMedia({
            colorScheme: mode === "dark" ? "dark" : "light",
            forcedColors: mode === "forced" ? "active" : "none",
          });
          const keyboard = width === 320 && text === 200;
          const naming = keyboard && (view === "create-module" || view === "create-service");
          const summary = page.locator("#editor summary").filter({ hasText: "Customize names" });
          for (const expanded of naming ? [false, true] : [false]) {
            const context = [view, width, height, text, mode].join(" ") + (expanded ? " names open" : "");
            if (expanded) await summary.press("Enter");
            const result = await page.evaluate(measure, text);
            states++;
            pairs += result.pairs;
            for (const issue of result.issues) report(issue, context);
            if (!result.targets.length) report("no keyboard targets", context);
            if (naming) assert.deepEqual(result.names, expanded ? ["rc-singular", "rc-plural"] : [], context);
            if (keyboard) {
              const issue = await tabThrough(page, result.targets);
              if (issue) report(issue, context);
              else tabs += result.targets.length;
            }
            if (expanded) await summary.press("Enter");
          }
        }
      }
    }
    t.diagnostic(states + " layouts, " + pairs + " adjacent pairs, " + tabs + " keyboard targets");
    assert.ok(pairs > 0 && tabs > 0);
    assert.deepEqual([...failures], []);
  },
);
