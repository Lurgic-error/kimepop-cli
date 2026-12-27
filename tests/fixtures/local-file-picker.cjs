const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Exercise the accessible trigger and its actual file input. Only test-owned
// temporary paths are handed to the browser's file chooser.
async function chooseLocalJSON(t, page, trigger, input, name, content) {
  assert.equal(path.basename(name), name);
  assert.match(name, /\.json$/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-chooser-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, name);
  fs.writeFileSync(source, content, { flag: "wx", mode: 0o600 });
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser", { timeout: 14000 }),
    trigger.press("Enter"),
  ]);
  assert.equal(picker.isMultiple(), false);
  assert.ok(
    await input.evaluate((own, opened) => own === opened && own.accept.split(",").includes(".json"), picker.element()),
    "the selected slot owns the JSON chooser",
  );
  await picker.setFiles(source);
}

module.exports = { chooseLocalJSON };
