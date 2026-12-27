const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const server = require("../../gui/server");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const button = (root, name) => root.getByRole("button", { name, exact: true });

async function start(t) {
  const host = await server({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 884 },
    colorScheme: "light",
    reducedMotion: "reduce",
    acceptDownloads: true,
  });
  if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto("http://127.0.0.1:" + host.address().port + "/?module=product");
  const guide = button(page, "Guide");
  const dialog = page.getByRole("dialog", { name: "Project builder guide" });
  const summary = dialog.locator("summary").filter({ hasText: "CLI reference and downloads" });
  const reference = dialog
    .locator("details")
    .filter({ has: page.locator("summary").filter({ hasText: "CLI reference and downloads" }) });
  return { page, dialog, guide, summary, reference };
}
async function check(page, ref, name) {
  await ref.locator("button").last().scrollIntoViewIfNeeded();
  assert.ok(
    await ref.evaluate((node) =>
      [node, node.closest(".guide-body"), node.closest("dialog")].every(
        (n) => n.scrollWidth <= n.clientWidth + 1,
      ),
    ),
    name,
  );
  if (process.env.KP_AXE)
    assert.deepEqual(
      await ref.evaluate(async (node) =>
        (
          await window.axe.run(node, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          })
        ).violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
      ),
      [],
      name,
    );
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
}
async function downloaded(page, control, name, expected) {
  const file = page.waitForEvent("download");
  await control.click();
  const download = await file;
  assert.equal(download.suggestedFilename(), name);
  assert.equal(await fs.readFile(await download.path(), "utf8"), expected);
  await download.delete();
}
test(
  "Guide opens the active Go CLI reference, with exact downloads at large and narrow sizes",
  { skip: !go },
  async (t) => {
    const { page, dialog, guide, summary, reference } = await start(t);
    const cli = (...args) => execFileSync(go, args, { encoding: "utf8" });
    const version = JSON.parse(cli("version")).version;
    await page.waitForFunction(() => !!localStorage.getItem("kimepop.design.1"));
    const before = await page.evaluate(() => localStorage.getItem("kimepop.design.1"));
    const requests = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/cli-reference")) requests.push(r.postData());
    });
    await guide.press("Enter");
    await summary.waitFor();
    assert.equal(requests.length, 0);
    await summary.press("Enter");
    await reference.getByText("kimepop-go " + version, { exact: true }).waitFor();
    assert.deepEqual(requests, ['"go"']);
    await check(page, reference, "go-reference-light");
    await downloaded(
      page,
      button(reference, "Download field types"),
      "kimepop-go-fields.txt",
      cli("field-types"),
    );
    await downloaded(
      page,
      button(reference, "Download module schema"),
      "kimepop-go.schema.json",
      cli("spec-schema"),
    );
    await page.setViewportSize({ width: 768, height: 690 });
    await page.emulateMedia({ colorScheme: "dark" });
    await check(page, reference, "go-reference-dark");
    for (const shell of ["Bash", "Zsh", "Fish"]) {
      const arg = shell.toLowerCase();
      await downloaded(
        page,
        button(reference, "Download " + shell + " completion"),
        "kimepop-go." + arg + ".txt",
        cli("completion", arg),
      );
    }
    await page.setViewportSize({ width: 320, height: 552 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await page.emulateMedia({ forcedColors: "active" });
    await check(page, reference, "go-reference-320-200");
    await button(reference, "Download Fish completion").press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(
      await button(page, "Project navigation").evaluate((n) => n === document.activeElement),
      "return to the visible navigation when the rail collapses",
    );
    assert.equal(await page.evaluate(() => localStorage.getItem("kimepop.design.1")), before);
  },
);
test("Node.js guide recovers from a read error and offers only runtime-appropriate downloads", async (t) => {
  const { page, dialog, guide, summary, reference } = await start(t);
  await button(page.locator("#editor"), "Node.js").click();
  await page.route("**/cli-reference", (route) => route.abort(), { times: 1 });
  await guide.click();
  await summary.click();
  await reference.getByRole("alert").waitFor();
  await button(reference, "Try again").press("Enter");
  await reference.getByText("kimepop " + require("../../package.json").version, { exact: true }).waitFor();
  assert.equal(await reference.getByRole("button").count(), 1);
  await check(page, reference, "node-reference");
  await downloaded(
    page,
    button(reference, "Download field types"),
    "kimepop-fields.txt",
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), "field-types"], { encoding: "utf8" }),
  );
  await summary.press("Space");
  await reference.getByRole("button").waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await guide.evaluate((n) => n === document.activeElement));
});
