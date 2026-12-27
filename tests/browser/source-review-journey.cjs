const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/database-review.cjs");
const gui = require("../../gui/server");
const project = require("../../gui/project");
const { nodeDiff } = require("../../gui/source-inspector");

test("generated Node previews accept only literal numeric bounds from the schema generator", () => {
  const diff = (line) =>
    nodeDiff(undefined, {
      data: Buffer.from(
        "/* kimepop:generated — do not edit. */\n" +
          "  /* ---------- domain fields ---------- */\n" +
          "  score: { type: " + line + " },\n};\n",
      ),
    });
  for (const declaration of [
    "Number, required: true, index: true, min: 1, max: 5",
    "Number, min: -1.25",
    "Number, max: 0",
    "Number, min: -1e-7, max: 1e+21",
    "[Number], min: 0, max: 1",
  ])
    assert.equal(diff(declaration), "+   score: { type: " + declaration + " },");
  for (const declaration of [
    "Number, min: getLimit()",
    "Number, min: 0, max: 1e309",
    "Number, min: 1e-9999",
    "Number, min: 01",
    "Number, min: -0",
    "Number, min: 1 /* custom */",
    "Number, min: 1, min: 2",
    "Number, min: 1, default: 2",
    "Number, min: 1, select: false",
    'Number, max: "5"',
    "Number, min: 2, validate: check",
    "String, min: 1",
  ])
    assert.equal(diff(declaration), undefined);
});

// Compare every original and generated file independently of the GUI revision.
// The recovery directory is the only tree intentionally excluded.
function snapshot(root) {
  const result = {};
  for (const file of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    const absolute = path.join(file.parentPath, file.name);
    const relative = path.relative(root, absolute).replaceAll("\\", "/");
    if (file.isDirectory() || relative.startsWith(".kimepop/.gui-backups/")) continue;
    assert.ok(file.isFile());
    const { mode, uid, gid } = fs.statSync(absolute);
    result[relative] = [mode, uid, gid, createHash("sha256").update(fs.readFileSync(absolute)).digest("hex")];
  }
  return result;
}

function changed(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((file) => String(before[file]) !== String(after[file]))
    .sort();
}

test("Node crmSurvey.rating retains its bounds, reviewed diff and extension through recovery", async (t) => {
  const { root, cli, run } = fixture(t, "node", "index-pair");
  const spec = "src/modules/crmSurvey/crmSurvey.spec.js";
  const generated = "src/modules/crmSurvey/_generated/schema.js";
  const guide = "docs/_generated/KIMEPOP.md";
  const hook = "src/modules/crmSurvey/use-cases/createCrmSurvey.js";
  const read = (rel, dir = root) => fs.readFileSync(path.join(dir, rel), "utf8");
  const guideContent = read(guide);
  fs.unlinkSync(path.join(root, guide));
  fs.appendFileSync(path.join(root, hook), "\nmodule.exports.localRating = (n) => n >= 1 && n <= 5;\n");
  const extension = read(hook);
  const before = snapshot(root);
  const instance = project(root, cli);
  const original = instance.read();
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  // Do not use the developer's actual system clipboard.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          if (window.denyCopy) throw new Error("Copy unavailable");
          window.copied = text;
        },
      },
    });
  });
  const attempts = [];
  const unexpected = [];
  page.on("pageerror", (e) => unexpected.push(e.name));
  page.on("request", (request) => {
    const route = new URL(request.url()).pathname;
    if (route === "/apply") attempts.push(request.postDataJSON().id);
    if (/^\/(?:database|migration|migrate|generate)(?:\/|$)/.test(route)) unexpected.push(route);
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const b = (name) => page.getByRole("button", { name, exact: true }).first();
  const dialog = page.locator("dialog[open]").last();
  const open = async () => {
    await page.goto("about:blank");
    const choice = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
    assert.equal(choice.status(), 200);
    const { session } = await choice.json();
    await page.goto(origin + "/?view=schema&module=crmSurvey#project=" + session);
    const search = page.getByLabel("Search schema", { exact: true });
    await search.fill("crmSurvey.rating");
    await search.press("Enter");
    await b("Edit crmSurvey.rating").waitFor();
  };
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "node-rating-" + name + ".png") });
  };
  const card = async (indexed) => {
    const field = b("Edit crmSurvey.rating");
    assert.equal((await field.getAttribute("aria-description")).includes("Indexed"), indexed);
    assert.equal((await field.locator("small").textContent()).includes("Indexed"), indexed);
  };
  const stage = async () => {
    await b("Edit crmSurvey.rating").click();
    await b("Advanced settings").press("Enter");
    await dialog.getByText("Indexed", { exact: true }).click();
    await b("Apply settings").click();
    await b("Done").click();
    await card(true);
  };
  const review = async () => {
    const pending = page.waitForResponse((r) => r.url().endsWith("/review"), { timeout: 30000 });
    await b("Review changes").click();
    const response = await pending;
    assert.equal(response.status(), 200);
    await b("Apply changes").waitFor({ timeout: 30000 });
    return response.json();
  };
  await open();
  await card(false);
  await b("Inspect selection").focus();
  await page.keyboard.press("?");
  await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await b("Inspect selection").evaluate((el) => el === document.activeElement));
  await stage();
  await b("Inspect selection").press("Enter");
  const pending = page.waitForResponse((r) => r.url().endsWith("/review"), { timeout: 30000 });
  await b("Generated code").press("Enter");
  const view = await (await pending).json();
  await dialog.getByText("Generated file", { exact: true }).waitFor();
  await shot(view.generated.proposed ? "preview" : "unavailable");
  const saved = "  rating: { type: Number, required: true, min: 1, max: 5 },";
  const proposed = "  rating: { type: Number, required: true, index: true, min: 1, max: 5 },";
  assert.equal(view.generated.saved, saved);
  assert.equal(view.generated.proposed, proposed);
  assert.equal(view.revision, original.revision);
  const diff = "- " + saved + "\n+ " + proposed;
  assert.equal(view.files.find((f) => f.path === view.generated.path).diff, diff);
  assert.ok((await dialog.textContent()).includes(diff));
  assert.equal(instance.read().revision, original.revision);
  await page.keyboard.press("Escape");
  assert.ok(await b("Inspect selection").evaluate((el) => el === document.activeElement));
  const initial = await review();
  assert.deepEqual(initial.files.map((f) => f.path).sort(), [spec, generated, guide].sort());
  assert.ok(!JSON.stringify(initial).includes("localRating"));
  assert.ok((await dialog.innerText()).includes(original.revision.slice(0, 12)));
  await dialog.getByText("Design changes", { exact: true }).press("Enter");
  const summary = await dialog.getByText(/^crmSurvey\.rating ·/).innerText();
  assert.match(summary, /Min 1.*Max 5.*→.*Indexed.*Min 1.*Max 5/);
  const record = dialog.locator("li details").filter({ hasText: generated });
  await record.locator("summary").press("Enter");
  assert.equal(await record.locator("pre").textContent(), diff);
  assert.match(await record.locator("summary").innerText(), /Generated for crmSurvey/);
  const source = dialog.locator("li details").filter({ hasText: spec });
  assert.match(await source.locator("summary").innerText(), /Requested definition/);
  await record.getByRole("button", { name: "Copy diff" }).press("Enter");
  assert.equal(await page.evaluate(() => window.copied), diff);
  await page.evaluate(() => { window.denyCopy = true; });
  await record.getByRole("button", { name: "Copy diff" }).click();
  assert.ok(await record.locator("pre").evaluate((el) => el === document.activeElement));
  await shot("review");
  await record.locator("summary").press("Enter");
  const guideRow = dialog.locator("li details").filter({ hasText: guide });
  await guideRow.locator("summary").click();
  assert.match(await guideRow.innerText(), /Documentation refresh/);
  assert.match(await guideRow.locator("pre").textContent(), /^# kimepop spec reference/);
  assert.equal(await guideRow.locator("pre").textContent(), initial.files.find((f) => f.path === guide).outline);
  await guideRow.locator("pre").scrollIntoViewIfNeeded();
  await shot("guide");
  for (const [width, colorScheme, forcedColors] of [
    [1440, "dark", "none"],
    [768, "light", "active"],
    [320, "dark", "none"],
  ]) {
    await page.setViewportSize({ width, height: 780 });
    await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
    await page.evaluate((w) => { document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"; }, width);
    await guideRow.locator("summary").focus();
    await page.keyboard.press("Tab");
    assert.ok(await guideRow.locator("pre").evaluate((el) => el === document.activeElement));
    await guideRow.locator("pre").press("End");
    assert.ok(await guideRow.locator("pre").evaluate((el) => {
      const code = el.getBoundingClientRect();
      const body = el.closest(".body").getBoundingClientRect();
      const list = el.closest(".files").getBoundingClientRect();
      return Math.min(code.bottom, body.bottom, list.bottom) - Math.max(code.top, body.top, list.top) >= 36;
    }), "Guide preview is reachable by keyboard at " + width);
    assert.ok(await dialog.evaluate((d) =>
      [d, ...d.querySelectorAll(".body,.files,summary,pre,footer,button")]
        .every((el) => el.scrollWidth <= el.clientWidth + 1),
    ), "Source review and controls fit at " + width);
    await shot("guide-" + width);
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = "100%"; });
  await page.setViewportSize({ width: 1120, height: 780 });
  await page.emulateMedia({ colorScheme: "light", forcedColors: "none", reducedMotion: "reduce" });
  await b("Cancel").click();
  await card(true);
  await b("Undo").click();
  await card(false);
  assert.deepEqual(changed(before, snapshot(root)), []);
  assert.equal(attempts.length, 0);
  await stage();
  const blocked = await review();
  const backups = path.join(root, ".kimepop/.gui-backups");
  const reserved = path.join(backups, blocked.id);
  fs.mkdirSync(reserved, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(reserved, "keep"), "reserved", { flag: "wx", mode: 0o600 });
  await b("Apply changes").click();
  await dialog.getByText(/source files did not change/i).first().waitFor();
  await shot("blocked");
  await b("Keep editing").click();
  await card(true);
  assert.deepEqual(changed(before, snapshot(root)), []);
  const conflict = await review();
  // A second developer edits the actual extension, not a synthetic lock flag.
  fs.appendFileSync(path.join(root, hook), "// Concurrent extension edit.\n");
  await b("Apply changes").click();
  await dialog.getByText(/changed since review/i).first().waitFor();
  await shot("conflict");
  await b("Keep editing").click();
  await card(true);
  assert.deepEqual(changed(before, snapshot(root)), [hook]);
  assert.equal(read(hook), extension + "// Concurrent extension edit.\n");
  fs.writeFileSync(path.join(root, hook), extension);
  const approved = await review();
  assert.deepEqual(approved.files, initial.files);
  await b("Apply changes").click();
  await dialog.getByText("Changes applied", { exact: true }).waitFor();
  await shot("saved");
  assert.deepEqual(attempts, [blocked.id, conflict.id, approved.id]);
  assert.equal(new Set(attempts).size, 3);
  assert.equal(read("keep", reserved), "reserved");
  assert.equal(read(guide), guideContent);
  assert.equal(read(hook), extension);
  assert.ok(read(generated).includes(proposed));
  const after = snapshot(root);
  assert.deepEqual(changed(before, after), [spec, generated, guide].sort());
  await page.keyboard.press("Escape");
  await open();
  await card(true);
  await shot("reopened");
  for (let i = 0; i < 2; i++) {
    run(["generate"]);
    assert.deepEqual(changed(after, snapshot(root)), []);
    assert.equal(read(hook), extension);
  }
  // The documented restore is manual. Replay it in another copy only.
  const backup = path.join(backups, approved.id);
  const copy = path.join(path.dirname(root), "recovered", path.basename(root));
  fs.mkdirSync(path.dirname(copy), { mode: 0o700 });
  fs.cpSync(root, copy, { recursive: true, filter: (p) => path.basename(p) !== ".gui-backups" });
  assert.deepEqual(JSON.parse(read("added.json", backup)), [guide]);
  for (const file of [spec, generated]) {
    assert.deepEqual(snapshot(backup)[file], before[file]);
    fs.copyFileSync(path.join(backup, file), path.join(copy, file));
  }
  fs.unlinkSync(path.join(copy, guide));
  assert.deepEqual(changed(before, snapshot(copy)), []);
  assert.equal(project(copy, cli).read().revision, original.revision);
  assert.equal(read(hook, copy), extension);
  assert.deepEqual(changed(after, snapshot(root)), []);
  // Inspect a separate change which also affects another module's code.
  await b("Edit crmSurvey.recordId").click();
  await b("Remove crmSurvey.recordId").click();
  await dialog.getByRole("button", { name: "Remove field", exact: true }).click();
  const linked = await review();
  const dependent = "src/modules/crmRecord/_generated/referencedBy.js";
  assert.equal(linked.files.find((f) => f.path === dependent).related, "crmSurvey");
  const row = dialog.locator("li details").filter({ hasText: dependent });
  await row.locator("summary").press("Enter");
  assert.match(await row.innerText(), /Dependency.*crmSurvey/);
  await dialog.getByText("Design changes", { exact: true }).click();
  assert.match(await dialog.getByText(/^crmSurvey\.recordId ·/).innerText(), /Reference to crmRecord.*→ Absent/);
  await shot("dependency");
  await page.keyboard.press("Escape");
  await b("Undo").click();
  await b("Edit crmSurvey.recordId").waitFor();
  assert.deepEqual(changed(after, snapshot(root)), []);
  assert.equal(attempts.length, 3);
  assert.deepEqual(unexpected, []);
  t.diagnostic("Restored " + Object.keys(before).length + " original files with matching bytes and permissions.");
});

test("workspace source review identifies the verified service guide without exposing an edited sibling", async (t) => {
  const { root, read, origin, pick } = await require("../workspace-fixture.cjs")(t, "node");
  const guide = (name) => path.join(root, "services", name, "docs/_generated/KIMEPOP.md");
  fs.unlinkSync(guide("catalog"));
  fs.appendFileSync(guide("vendors"), "\n## Local only material\n");
  const before = await read();
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 820 }, colorScheme: "dark" });
  page.setDefaultTimeout(12000);
  await page.goto(origin + "/?view=workspace&task=operations#project=" + (await pick()));
  const b = (name) => page.getByRole("button", { name, exact: true }).first();
  await b("Select visible").click();
  await b("Task · Validate").click();
  await page.getByRole("option", { name: "Generate source", exact: true }).click();
  await b("Preview source changes").click();
  const review = page.getByRole("dialog", { name: "Review generated source" });
  await review.waitFor({ timeout: 30000 });
  assert.match(await review.innerText(), /2 files in 2 services/);
  const details = review.locator("details").filter({ hasText: "services/catalog/docs/_generated/KIMEPOP.md" });
  assert.equal(await details.count(), 1);
  await details.locator("summary").press("Enter");
  assert.match(await details.innerText(), /Guide outline/);
  assert.match(await details.locator("pre").textContent(), /^# kimepop spec reference/);
  assert.equal(await review.locator("details").filter({ hasText: "services/vendors/" }).count(), 0);
  assert.doesNotMatch(await review.textContent(), /Local only material/);
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "workspace-guide.png") });
  await review.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
  assert.equal((await read()).revision, before.revision);
  assert.equal(fs.existsSync(guide("catalog")), false);
  assert.ok(fs.readFileSync(guide("vendors"), "utf8").includes("Local only material"));
});
