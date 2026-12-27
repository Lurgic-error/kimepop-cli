const test = require("node:test");
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { chromium } = require("playwright");
test("audit checkpoints can be saved and independently verified after reopening", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-proof-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.KIMEPOP_GUI_HOME = dir + "/state";
  require("node:child_process").execFileSync(
    process.execPath,
    [require.resolve("../../bin/cli"), "new", "sample", "--db", "sqlite"],
    { cwd: dir, stdio: "pipe" },
  );
  const root = fs.realpathSync(dir + "/sample");
  const server = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  page.setDefaultTimeout(4500);
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  await click("Open project");
  await click("Choose folder…");
  await click("Console");
  await click("Audit log");
  await page.getByText("Write activity appears after the first operation.").waitFor();
  const state = dir + "/state/" + require("node:crypto").createHash("sha256").update(root).digest("hex");
  const log = require("../../gui/activity")(state, root);
  const event = { id: require("node:crypto").randomUUID(), description: "POST /fixture" };
  log.append({ ...event, state: "pending" });
  log.append({ ...event, state: "complete", status: 201 });
  await page.reload();
  const download = page.waitForEvent("download").catch(() => null);
  await click("Save checkpoint");
  const value = fs.readFileSync(await (await download).path(), "utf8").trim();
  assert.equal(value, log.inspect().checkpoint);
  require("../../scripts/acceptance/control-receipt.cjs").confirm("audit-checkpoint");
  log.append({ ...event, id: require("node:crypto").randomUUID(), state: "pending" });
  const address = "https://127.0.0.1:1/receipts";
  require("../../gui/settings").writeJSON(path.join(state, "archive.json"), {
    origin: "https://127.0.0.1:1",
    put: address + "?put=fixture",
    head: address + "?head=fixture",
    kms: "fixture",
    until: new Date(Date.now() + 86400000).toISOString().replace(/\.\d+Z$/, "Z"),
  });
  await page.reload();
  await click("Review archive");
  await page
    .locator("dialog")
    .getByText(/Upload 3 receipts/)
    .waitFor();
  const receipt = page.locator("section .body > .adm-value").first();
  assert.ok(
    await receipt.evaluate(
      (el) => el.offsetHeight <= [...el.children].reduce((n, child) => n + child.offsetHeight, 0) + 10,
    ),
    "Archive fields must fit their contents",
  );
  await page.keyboard.press("Escape");
  assert.equal(fs.readdirSync(state).filter((name) => name.startsWith("archive-")).length, 0);
  await click("Review archive");
  await click("Lock 3 receipts");
  await page.getByText(/Archive outcome unknown/).waitFor();
  await page.reload();
  await click("Check status");
  await page.getByText(/Archive outcome unknown/).waitFor();
  assert.equal(fs.readdirSync(state).filter((name) => name.startsWith("archive-")).length, 1);
  assert.equal(await page.getByRole("button", { name: "Review archive" }).count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /put=fixture|head=fixture/);
  await click("Verify checkpoint");
  await page.getByLabel("Saved checkpoint", { exact: true }).fill("KP1.invalid");
  await click("Check history");
  await page.getByText(/checkpoint does not match/).waitFor();
  await page.getByLabel("Saved checkpoint", { exact: true }).fill(value);
  await click("Check history");
  await page.getByText(/Verified the first 2 of 3/).waitFor();
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: process.env.KP_EVIDENCE + "/audit-verified.png" });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  for (const width of [768, 320]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    const locked = page.getByRole("button", { name: "Check status", exact: true }).first();
    await locked.scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: process.env.KP_EVIDENCE + "/audit-locked-" + width + ".png" });
  }
});
