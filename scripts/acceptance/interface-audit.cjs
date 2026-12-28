// Run with node --test scripts/acceptance/interface-audit.cjs.
// These are the starter project's entry states, including connection prompts.
// Authenticated actions and the embedded Go host have separate browser tests.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { editor } = require("../../tests/browser/fixture-editor.cjs");

const routes = [
  "overview",
  "architecture",
  "impact",
  "projects",
  "modules",
  "module&module=product",
  "module-config&module=product",
  "service-list",
  "service&owner=inventory-api",
  "project-settings",
  "new-project",
  "new-sibling",
  "create-module",
  "create-service",
  "setup",
  "fields",
  "console",
  "schema",
  "field-rules",
  "indexes",
  "privacy",
  "connections",
  "migrations",
  "backups",
  "numbering",
  "workflow",
  "rules",
  "formulas",
  "actions",
  "endpoints",
  "permissions",
  "services",
  "roles",
  "users",
  "account-policy",
  "api-keys",
  "tenants",
  "audit",
  "records",
  "api",
  "docs",
  "reports",
  "server",
  "jobs",
  "events",
  "files",
  "environment",
  "plugins",
  "tests",
  "releases",
];
async function inspect({ scale, scan }) {
  document.documentElement.style.fontSize = scale + "%";
  await document.fonts.ready;
  await new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  const page = document.documentElement;
  const issues = [];
  if (page.scrollWidth > innerWidth + 1 || page.scrollHeight > innerHeight + 1) issues.push("page overflow");
  const ids = new Set();
  for (const el of document.querySelectorAll("[id]")) {
    if (ids.has(el.id)) issues.push("duplicate ID " + el.id);
    ids.add(el.id);
  }
  for (const el of document.querySelectorAll("button,summary,select,h1,h2,h3,label,main,[role=group]")) {
    if (el.clientHeight <= 1 || el.clientWidth <= 1 || el.scrollWidth <= el.clientWidth + 3) continue;
    const css = getComputedStyle(el);
    if (css.textOverflow === "ellipsis" || css.clipPath !== "none" || css.clip !== "auto") continue;
    issues.push("overflow in " + el.tagName + " " + el.className);
  }
  if (scan) {
    const result = await axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    for (const v of result.violations) issues.push([v.id, v.nodes.map((n) => n.target)]);
  }
  return issues;
}
for (const runtime of ["go", "node"])
  test(runtime + " starter routes reflow and expose labelled controls", async (t) => {
    const { starter } = await import("../../gui/web/design.mjs");
    const { page, open, main } = await editor(t, { ...starter(), runtime });
    if (!process.env.KP_AXE) await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
    const failures = [];
    for (const route of routes) {
      await open(route);
      const title = await main.locator("h1").first().innerText();
      assert.ok(title && title !== "Item unavailable", route);
      for (const [width, scale, scan] of [
        [1440, 100, true],
        [768, 100, false],
        [320, 200, true],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 650 : 850 });
        await page.emulateMedia({ colorScheme: width === 320 ? "dark" : "light" });
        const issues = await page.evaluate(inspect, { scale, scan });
        if (issues.length) failures.push({ route, width, issues });
      }
    }
    t.diagnostic(
      runtime + " · " + routes.length + " routes at 1440, 768 and 320 px. Axe at 1440 and 320 px.",
    );
    assert.deepEqual(failures, []);
  });

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../scripts/register.cjs")) ? test : test.skip)("register filters, criterion results and review panels expose their visible labels", async (t) => {
  const { serveRegister } = require("../register.cjs");
  const { browserType } = require("../../tests/browser/fixture-engine.cjs");
  const server = await serveRegister({ port: 0 });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.addInitScript({ path: process.env.KP_AXE || require.resolve("axe-core/axe.min.js") });
  const base = "http://127.0.0.1:" + server.address().port + "/";
  const issues = [];
  for (const [width, scale] of [
    [1440, 100],
    [768, 100],
    [320, 200],
  ]) {
    await page.setViewportSize({ width, height: 780 });
    await page.emulateMedia({ colorScheme: width === 320 ? "dark" : "light" });
    for (const url of [
      "?group=go-node&remaining=open",
      "?group=go-node&remaining=open&section=K22&panel=criteria&checks=open",
      "?group=roadmap&status=Partially+met&priority=P0",
      "?section=F09&panel=criteria",
      "?section=R03",
    ]) {
      await page.goto(base + url);
      if (url.includes("section=")) await page.locator("dialog[open]").waitFor();
      if (url.includes("section=F09")) await page.locator('summary[data-check="F09.02"]').click();
      const findings = await page.evaluate(inspect, { scale, scan: true });
      if (findings.length) issues.push({ url, width, findings });
    }
  }
  assert.deepEqual(issues, []);
});
