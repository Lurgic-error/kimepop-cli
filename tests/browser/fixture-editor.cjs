const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
async function editor(t, initial, { chooseFolder = null, prefix = "nav" } = {}) {
  const server = await gui({ port: "0", chooseFolder });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 945 }, reducedMotion: "reduce" });
  if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
  page.setDefaultTimeout(6400);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  if (initial)
    await page.addInitScript((data) => {
      if (!localStorage.getItem("kimepop.design.1"))
        localStorage.setItem("kimepop.design.1", JSON.stringify(data));
    }, initial);
  const base = "http://127.0.0.1:" + server.address().port + "/";
  const main = page.locator("#editor");
  const top = page.locator("#top");
  const rail = page.locator("#rail");
  const b = (name, scope = main) => scope.getByRole("button", { name, exact: true });
  const current = () => new URL(page.url()).searchParams;
  const snapshot = async (label) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, prefix + "-" + label + ".png") });
    assert.equal(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          document.documentElement.scrollHeight <= innerHeight + 1,
      ),
      true,
      label + " shell fit",
    );
    if (process.env.KP_AXE) {
      const findings = await page.evaluate(async () => {
        const root = [...document.querySelectorAll("dialog[open]")].at(-1) || document;
        const result = await window.axe.run(root, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        });
        return result.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]);
      });
      assert.deepEqual(findings, [], label + " WCAG A and AA");
    }
  };
  const ready = async (view) => {
    await page.waitForURL((url) => url.searchParams.get("view") === view);
    await main.locator("h1").waitFor();
  };
  const open = async (query) => {
    await page.goto(base + "?view=" + query);
    await main.locator("h1").waitFor();
  };
  const narrow = async () => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 320, height: 710 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  };
  return { page, main, top, rail, b, current, snapshot, ready, open, narrow, base };
}

module.exports = { editor };

async function sourceEditor(t, runtime, options = {}) {
  const fs = require("node:fs");
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-editor-")));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const name = "fielddesk";
  const go = runtime === "go";
  const root = path.join(work, name);
  const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../../bin/cli")];
  const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
  run(work, go ? "new" : "create-project", name, "--db", options.database || "postgres");
  run(root, "add-module", "shipment", "--fields", options.fields || "label:string!,weight:integer");
  if (options.iam) run(root, "add-iam");
  const project = require("../../gui/project")(root, cli);
  const initial = project.read();
  const ctx = await editor(t, null, { chooseFolder: async () => root, prefix: "source-" + runtime });
  const { page, base } = ctx;
  const site = new URL(base).origin;
  const choice = await page.request.post(site + "/choose", { data: {}, headers: { Origin: site } });
  assert.equal(choice.status(), 200);
  const { session } = await choice.json();
  assert.ok(session);
  const visit = async (query) => {
    await page.goto(base + "?view=" + query + "#project=" + session);
    await ctx.main.locator("h1").waitFor();
  };
  return { ...ctx, root, project, initial, visit };
}
module.exports.sourceEditor = sourceEditor;
