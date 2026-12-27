const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const { fixture } = require("../../scripts/benchmark-generation.cjs");
const key = "kimepop.design.1";
const button = (root, name) => root.getByRole("button", { name, exact: true }).first();
const shot = (page, id) =>
  process.env.KP_EVIDENCE &&
  page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "import-" + id + ".png") });
const aligned = async (modal) => {
  const result = await modal.evaluate((el) => {
    const buttons = [...el.querySelectorAll("footer button")].map((b) => b.getBoundingClientRect());
    return (
      buttons.length === 3 &&
      el.clientWidth >= el.scrollWidth &&
      buttons.every((b) => b.height === buttons[0].height && Math.abs(b.width - buttons[0].width) < 1)
    );
  });
  assert.equal(result, true, "Review actions should share the same available width and height");
};

async function setup(t) {
  const server = await host({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 1440, height: 920 },
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(10000);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const url = "http://127.0.0.1:" + server.address().port + "/?view=fields";
  const first = (p) => p.getByLabel("Field name 1", { exact: true });
  await page.goto(url);
  await first(page).waitFor();
  const raw = () => page.evaluate((key) => localStorage.getItem(key), key);
  const original = JSON.parse(await raw());
  const upload = async (name, design = { ...original, name }) => {
    const chooser = page.waitForEvent("filechooser");
    await button(page, "Open design").click();
    await (
      await chooser
    ).setFiles({
      name: name + ".kimepop.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(design)),
    });
  };
  const modal = page.getByRole("dialog", { name: "Open design?" });
  const confirm = () => button(modal, "Open design").click();
  const snapshot = () =>
    page.evaluate(() => [
      location.href,
      document.title,
      document.querySelector('#module [aria-label="Field name 1"]')?.value,
    ]);
  return { context, page, url, first, raw, original, upload, modal, confirm, snapshot, errors };
}

test("a denied replacement keeps the editor, downloaded original and file review ready for a single retry", async (t) => {
  const { page, raw, original, upload, confirm, modal, snapshot, errors } = await setup(t);
  const before = await snapshot();
  await page.evaluate((key) => {
    const write = Storage.prototype.setItem;
    window.denied = true;
    window.replacements = 0;
    Storage.prototype.setItem = function (k, v) {
      if (this === localStorage && k === key) {
        if (window.denied) throw new DOMException("Blocked in the local fixture", "QuotaExceededError");
        window.replacements++;
      }
      return write.call(this, k, v);
    };
  }, key);
  await upload("replacement");
  await confirm();
  await shot(page, "quota");
  assert.equal(await modal.isVisible(), true, "Preserve file review when storage is unavailable");
  const error = modal.getByRole("alert");
  assert.match(await error.innerText(), /could not save|storage/i);
  assert.equal(await error.evaluate((el) => el === document.activeElement), true);
  await aligned(modal);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(JSON.parse(await raw()), original);
  const download = page.waitForEvent("download");
  await button(modal, "Save design").click();
  assert.deepEqual(JSON.parse(fs.readFileSync(await (await download).path(), "utf8")), original);
  await page.evaluate(() => (window.denied = false));
  await confirm();
  await modal.waitFor({ state: "hidden" });
  assert.equal(JSON.parse(await raw()).name, "replacement");
  assert.equal(await page.evaluate(() => window.replacements), 1);
  await page.reload();
  await page.locator("#editor h1").first().waitFor();
  assert.equal(JSON.parse(await raw()).name, "replacement");
  assert.deepEqual(errors, []);
});

test("a real second tab changing the saved draft during import review retains both originals", async (t) => {
  const { context, page, url, first, raw, upload, confirm, modal, snapshot, errors } = await setup(t);
  const other = await context.newPage();
  await other.goto(url);
  await first(other).waitFor();
  const before = await snapshot();
  await upload("replacement");
  await modal.waitFor();
  await page.setViewportSize({ width: 768, height: 780 });
  await page.emulateMedia({ colorScheme: "dark" });
  await first(other).fill("otherSaved");
  await confirm();
  await shot(page, "conflict");
  assert.equal(await modal.isVisible(), true, "An intervening edit should stop replacement");
  assert.match(await modal.getByRole("alert").innerText(), /another tab|saved draft changed/i);
  assert.equal(
    await button(modal, "Open design").isDisabled(),
    true,
    "Conflicting files require a fresh review",
  );
  await aligned(modal);
  assert.equal(JSON.parse(await raw()).modules[0].fields[0].name, "otherSaved");
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(await snapshot(), before);
  assert.equal(await first(page).inputValue(), "name");
  assert.equal(await first(other).inputValue(), "otherSaved");
  assert.deepEqual(errors, []);
});

test("a late first file cannot put a second review over the current upload", async (t) => {
  const { page, raw, original, upload, confirm, modal, errors } = await setup(t);
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = async function () {
      const data = await read.call(this);
      if (this.name.startsWith("older")) {
        await new Promise((resolve) => (window.finishFirst = resolve));
        window.firstReturned = true;
      }
      return data;
    };
  });
  await upload("older");
  await page.waitForFunction(() => !!window.finishFirst);
  await upload("latest");
  await modal.getByText("latest.kimepop.json", { exact: true }).waitFor();
  await page.evaluate(() => window.finishFirst());
  await page.waitForFunction(() => window.firstReturned);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(await page.locator("dialog[open]").count(), 1, "Show only the most recent review");
  assert.deepEqual(JSON.parse(await raw()), original);
  await confirm();
  assert.equal(JSON.parse(await raw()).name, "latest");
  assert.deepEqual(errors, []);
});

test("canceling a 1000-module import never stages it as a saved draft before confirmation", async (t) => {
  const { page, raw, original, upload, modal, errors } = await setup(t);
  await upload("big", fixture("enterprise", "node"));
  await modal.waitFor();
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ forcedColors: "active" });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await shot(page, "large-cancel");
  await aligned(modal);
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(JSON.parse(await raw()), original);
  assert.deepEqual(errors, []);
});

test("architecture metadata and file order persist once across confirmation and reload", async (t) => {
  const { page, original, upload, confirm, modal, raw, errors } = await setup(t);
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const imported = { ...original, name: "ordered" };
  imported.architecture = architectureFor(imported);
  // Files written by an earlier editor put this optional property last.
  // A second serialization after review must not produce another write.
  imported.architecture.relations = [];
  await page.evaluate((key) => {
    window.writes = 0;
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (this === localStorage && k === key) window.writes++;
      return write.call(this, k, v);
    };
  }, key);
  await upload("ordered", imported);
  await confirm();
  await modal.waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(() => window.writes),
    1,
    "Save the exact architecture which will be displayed",
  );
  const confirmed = await raw();
  assert.deepEqual(JSON.parse(confirmed).architecture, imported.architecture);
  await page.reload();
  await page.locator("#editor h1").first().waitFor();
  assert.equal(await raw(), confirmed);
  assert.deepEqual(errors, []);
});
