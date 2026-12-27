const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const checkIAMCard = require("./fixture-iam-card.cjs");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

for (const runtime of ["go", "node"]) {
  test(runtime + " inline schema edits stay in review until applied and preserve IAM", async (t) => {
    const go = runtime === "go";
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-inline-project-"));
    const root = path.join(tmp, "helpdesk");
    const before = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = path.join(tmp, "private");
    let host, browser;
    t.after(async () => {
      await browser?.close();
      host?.close();
      if (before === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = before;
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const cli = go
      ? [process.env.KIMEPOP_GO || "kimepop-go"]
      : [process.execPath, require.resolve("../../bin/cli")];
    const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
    run(tmp, "new", "helpdesk", "--db", "sqlite");
    run(root, "m", "ticket", "-f", "title:string!");
    run(root, "add-iam");
    const modules = path.join(root, go ? "internal" : "src", "modules");
    const spec = (name) => {
      const folder = path.join(modules, name);
      return path.join(
        folder,
        fs.readdirSync(folder).find((file) => file.includes(".spec.")),
      );
    };
    const ticket = spec("ticket");
    const generated = path.join(modules, "ticket", go ? "module_gen.go" : "_generated/validators.js");
    const authored = path.join(modules, "ticket", go ? "hooks.go" : "policies/ticket.policy.js");
    assert.ok(fs.existsSync(authored));
    fs.appendFileSync(authored, "\n// Keep this project-specific ticket policy.\n");
    const managed = ["users", "roles", "sessions"];
    const protectedFiles = [authored, ...managed.map(spec)];
    const files = [...protectedFiles, ticket, generated, path.join(root, ".kimepop/state.json")];
    const originals = new Map(files.map((file) => [file, fs.readFileSync(file)]));
    const unchanged = (selection = files) => {
      for (const file of selection)
        assert.ok(
          originals.get(file).equals(fs.readFileSync(file)),
          "Unexpected change to " + path.relative(root, file),
        );
    };
    host = await gui({ port: "0", chooseFolder: async () => root });
    browser = await browserType.launch();
    const page = await browser.newPage({
      viewport: { width: 1440, height: 960 },
      colorScheme: go ? "light" : "dark",
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    const capture = async (step) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, runtime + "-inline-project-" + step + ".png"),
        });
    };
    const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
    const card = (name) => page.locator(".diagram").getByRole("article", { name, exact: true });
    const entry = card("ticket");
    const name = entry.getByLabel("Field name", { exact: true });
    const required = entry.getByRole("checkbox", { name: "Required", exact: true });
    const array = entry.getByRole("checkbox", { name: "Array", exact: true });
    const state = page.locator(".draft-state");
    const stats = page.locator(".schema-stats span").first();
    const feedback = entry.locator(".schema-feedback");
    const edit = button("Edit ticket.priority", entry);
    const configure = button("Configure ticket.priority", entry);
    const dialog = page.locator("dialog[open]").last();
    const protectIAM = async (options) => {
      for (const module of managed) {
        const item = card(module);
        await checkIAMCard(item, module, options);
      }
      unchanged(protectedFiles);
    };
    const assertCanvas = async () => {
      const query = new URL(page.url()).searchParams;
      assert.deepEqual(query.getAll("view"), ["schema"]);
      assert.deepEqual(query.getAll("module"), ["ticket"]);
      assert.equal(await dialog.count(), 0);
    };
    const base = "http://127.0.0.1:" + host.address().port + "/";
    await page.goto(base);
    await button("Open project").last().click();
    await button("Choose folder…").click();
    await button("Review changes").waitFor();
    const url = base + "?view=schema&module=ticket" + new URL(page.url()).hash;
    await page.goto(url);
    await entry.waitFor();
    await protectIAM();
    const originalCount = parseInt(await stats.innerText(), 10);
    assert.ok(originalCount > 0);
    assert.equal(await state.innerText(), "Project open");
    // Layout is personal even when an existing on-disk project is open.
    const title = button("Open ticket fields", entry);
    const position = () => entry.evaluate(n => [n.offsetLeft, n.offsetTop]);
    const [left, top] = await position();
    await title.press("Shift+ArrowDown");
    assert.deepEqual(await position(), [left, top + 16]);
    assert.equal(await state.innerText(), "Project open");
    await assertCanvas();
    await protectIAM();
    unchanged();
    await capture("moved");
    await button("Undo").press("Enter");
    assert.deepEqual(await position(), [left, top]);
    assert.equal(await state.innerText(), "Project open");
    unchanged();
    await button("Add field to ticket", entry).press("Enter");
    if (!(await name.isVisible())) await capture("before");
    assert.ok(await name.isVisible(), "Add field must open an inline editor in the ticket card.");
    await assertCanvas();
    await name.fill("priority");
    assert.equal(await state.innerText(), "Unapplied changes");
    assert.equal(await stats.innerText(), originalCount + 1 + " fields");
    assert.match(await feedback.innerText(), /ticket\.priority/);
    assert.ok(!(await required.isChecked()));
    assert.ok(!(await array.isChecked()));
    await required.press("Space");
    assert.ok(await required.isChecked());
    await required.press("Space");
    assert.ok(!(await required.isChecked()));
    unchanged();
    await button("Done", entry).click();
    await edit.waitFor();
    await assertCanvas();
    await edit.click();
    assert.equal(await name.inputValue(), "priority");
    await button("Type for ticket · string", entry).press("Enter");
    const options = page.getByRole("option");
    const { types } = await import("../../gui/web/design.mjs");
    const labels = await options.evaluateAll((els) => els.map((el) => el.value));
    assert.equal(labels.length, 42);
    assert.deepEqual(labels.sort(), [...types].sort());
    await page.getByRole("option", { name: "integer", exact: true }).click();
    await array.press("Space");
    assert.ok(await array.isChecked());
    assert.match(await feedback.innerText(), /ticket\.priority/);
    assert.match(await feedback.innerText(), /integer\[\]/);
    assert.equal(await stats.innerText(), originalCount + 1 + " fields");
    await assertCanvas();
    // A live field draft suspends canvas resizing until Apply or Cancel.
    await protectIAM({ editing: true });
    await capture("draft");
    // Changing lanes must not commit the field or send keyboard focus to
    // another card. Exercise both the compact shell and enlarged text.
    await array.focus();
    for (const width of [768, 320, 1440]) {
      await page.setViewportSize({ width, height: width === 320 ? 560 : 960 });
      await page.evaluate(
        async (size) => {
          document.documentElement.style.fontSize = size;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        },
        width === 320 ? "200%" : "",
      );
      await array.scrollIntoViewIfNeeded();
      assert.ok(await array.evaluate((el) => el.checked && el === document.activeElement));
      assert.equal(await name.inputValue(), "priority");
      assert.match(await feedback.innerText(), /integer\[\]/);
      const fits = await entry.evaluate((card) => {
        const editor = card.querySelector("form");
        const surfaces = [document.documentElement, document.querySelector("#editor"), card, editor];
        const [cancel, done] = [...editor.querySelectorAll(".schema-inline-actions button")].map((b) =>
          b.getBoundingClientRect(),
        );
        return (
          surfaces.every((el) => el.scrollWidth <= el.clientWidth + 1) &&
          (cancel.top !== done.top || cancel.height === done.height)
        );
      });
      assert.ok(fits, "Keep the editor within the canvas and align its actions at " + width + " px.");
      if (width !== 1440) await capture("draft-" + width);
    }
    assert.equal(await state.innerText(), "Unapplied changes");
    unchanged();
    await button("Done", entry).click();
    assert.match(await edit.innerText(), /integer\[\]/);
    const preview = await page.locator("#preview").innerText();
    assert.match(preview, go ? /kimepop-go generate/ : /kimepop generate/);
    assert.doesNotMatch(preview, /add-module ticket/);
    await edit.click();
    await name.fill("discarded");
    await button("Cancel", entry).click();
    await edit.waitFor();
    await assertCanvas();
    assert.equal(await state.innerText(), "Unapplied changes");
    await configure.click();
    await dialog.getByLabel("Description", { exact: true }).fill("Ticket priorities");
    await button("Apply settings", dialog).click();
    await assertCanvas();
    await protectIAM();
    unchanged();
    await button("Review changes").click();
    await button("Apply changes", dialog).waitFor({ timeout: 60000 });
    const review = await dialog.locator(".files").innerText();
    assert.ok(review.includes(path.relative(root, ticket)));
    assert.ok(review.includes(path.relative(root, generated)));
    for (const file of protectedFiles) assert.ok(!review.includes(path.relative(root, file)));
    unchanged();
    await button("Apply changes", dialog).click();
    await button("Done", dialog).click({ timeout: 30000 });
    const saved = JSON.parse(
      fs.readFileSync(ticket, "utf8").split("module.exports = ").at(-1).trim().replace(/;$/, ""),
    );
    assert.equal(saved.fields.title.required, true);
    assert.equal(saved.fields.priority.type, "integer");
    assert.equal(saved.fields.priority.array, true);
    assert.ok(!saved.fields.priority.required);
    assert.equal(saved.fields.priority.description, "Ticket priorities");
    assert.ok(!saved.fields.discarded);
    assert.match(fs.readFileSync(generated, "utf8"), /"priority"/);
    await page.reload();
    await edit.waitFor();
    await assertCanvas();
    await protectIAM();
    await capture("reopened");
    assert.equal(await state.innerText(), "Project open");
    assert.equal(await stats.innerText(), originalCount + 1 + " fields");
    await edit.press("Enter");
    assert.equal(await name.inputValue(), "priority");
    assert.ok(await button("Type for ticket · integer", entry).isVisible());
    assert.ok(await array.isChecked());
    assert.ok(!(await required.isChecked()));
    await button("Cancel", entry).click();
    await configure.click();
    assert.equal(await dialog.getByLabel("Description", { exact: true }).inputValue(), "Ticket priorities");
    await page.keyboard.press("Escape");
    await assertCanvas();
    assert.deepEqual(errors, []);
  });
}
