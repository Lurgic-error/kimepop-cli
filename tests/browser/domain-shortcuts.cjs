const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { databaseControls, button } = require("../fixtures/database-controls.cjs");

for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"]) {
  test(
    runtime + " reviews its SQLite index path and reorders a draft without writing to source or the database",
    { timeout: 120000 },
    async (t) => {
      const { page, open, dialog, press, reply, errors, enter, copied, app, sqlite, shot } =
        await databaseControls(t, runtime, {
          prepare({ run, root }) {
            const env = {
              DATABASE_URL: path.join(root, "review.db"),
              DB_DRIVER: "sqlite",
              KIMEPOP_MIGRATION_ACTOR: "review",
            };
            const exec = (...args) => run(args, { env });
            exec(
              "m",
              "ticket",
              "-f",
              "zone:string!,label:string!,created:integer",
              "--module-options",
              JSON.stringify({
                indexes: [{ fields: { zone: 1, label: -1 }, options: { unique: true } }],
              }),
            );
            exec("migrate", "create", "baseline");
            exec("migrate", "apply");
          },
        });
      const revision = (await app.request("/project")).revision;
      const indexSQL = () => {
        const db = sqlite();
        try {
          return db.prepare("SELECT name,sql FROM sqlite_master WHERE type='index' ORDER BY name").all();
        } finally {
          db.close();
        }
      };
      const before = indexSQL();
      const main = page.locator("main");
      const writes = [];
      page.on("request", (req) => {
        if (req.method() !== "POST") return;
        const p = new URL(req.url()).pathname;
        if (p === "/apply" || (p === "/indexes" && req.postDataJSON().action === "apply")) writes.push(p);
      });
      await open("indexes&module=ticket", "Add index");
      // Go SQLite indexes use the schema revision. Node.js SQLite has
      // a separate plan and receipt, with a copyable database ID.
      if (runtime === "go") {
        await main.getByText("Index changes enter the source review.", { exact: false }).waitFor();
        assert.equal(await button(main, "Inspect database").count(), 0);
      } else {
        const info = await reply("/indexes", () => press("Inspect database", main));
        assert.equal(info.target, "ticket");
        const [entry] = [...info.create, ...info.active];
        assert.ok(entry?.name);
        const copy = button(main, "Copy index ID " + entry.name);
        await copied(copy, entry.name);
        await page.evaluate(() => {
          navigator.clipboard.writeText = async () => {
            throw new DOMException("Unavailable", "NotAllowedError");
          };
        });
        await copy.click();
        await page.getByText("Select the ID and copy it manually.", { exact: true }).waitFor();
        await enter("Migrations", "migrations", main);
        await button(main, "Refresh history").waitFor();
        await page.goBack();
      }
      await button(main, "Add index").waitFor();
      await press("Add index", main);
      await press("Add column", dialog);
      const first = dialog.getByRole("button", { name: /^Column 1 · / });
      const second = dialog.getByRole("button", { name: /^Column 2 · / });
      const initial = [await first.innerText(), await second.innerText()];
      await press("Later", dialog);
      assert.deepEqual([await first.innerText(), await second.innerText()], initial.reverse());
      await shot("ordered-index-" + runtime);
      await press("Save index", dialog);
      await dialog.waitFor({ state: "hidden" });
      if (runtime === "node") await main.getByText("Save the module first", { exact: true }).waitFor();
      await reply("/review", () => press("Review changes", runtime === "node" ? main : page.locator("#top")));
      await button(dialog, "Apply changes").waitFor();
      assert.match(await dialog.innerText(), /ticket/i);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await app.request("/project")).revision, revision);
      assert.deepEqual(indexSQL(), before);
      assert.deepEqual(writes, []);
      assert.deepEqual(errors, []);
    },
  );

  test(
    runtime + " removes a response field in place while retaining its other declaration and authored handler",
    { timeout: 120000 },
    async (t) => {
      const go = runtime === "go";
      let hook, content;
      const { page, open, dialog, press, app, errors } = await databaseControls(t, runtime, {
        prepare({ run, root }) {
          run(["m", "ticket", "-f", "title:string!"]);
          const dir = path.join(root, go ? "internal/modules/ticket" : "src/modules/ticket");
          const specPath = path.join(dir, go ? "ticket.spec.json" : "ticket.spec.js");
          const spec = go ? JSON.parse(fs.readFileSync(specPath, "utf8")) : require(specPath);
          spec.customActions = {
            totals: { target: "query", permission: "ticket:totals", method: "GET", path: "totals" },
          };
          fs.writeFileSync(
            specPath,
            (go ? "" : "module.exports = ") + JSON.stringify(spec, null, 2) + (go ? "\n" : ";\n"),
          );
          run(["generate"]);
          hook = path.join(dir, go ? "action_totals.go" : "actions/totals/totals.hook.js");
          fs.appendFileSync(hook, "\n// Local change\n");
          content = fs.readFileSync(hook);
        },
      });
      const revision = (await app.request("/project")).revision;
      await open("endpoints&module=ticket", "Edit response for totals");
      await press("Edit response for totals");
      const field = (n) => dialog.getByLabel("Field name " + n, { exact: true });
      await field(1).fill("summary");
      await press("Add response field", dialog);
      await field(2).fill("expired");
      await press("Add response field", dialog);
      await field(3).fill("region");
      await press("Remove field 2", dialog);
      assert.equal(await field(1).inputValue(), "summary");
      assert.equal(await field(2).inputValue(), "region");
      assert.ok(await field(2).evaluate((f) => document.activeElement === f));
      await press("Review response", dialog);
      const review = await dialog.innerText();
      assert.match(review, /region/);
      assert.doesNotMatch(review, /expired/);
      await press("Apply response", dialog);
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
      assert.equal((await app.request("/project")).revision, revision);
      assert.deepEqual(fs.readFileSync(hook), content);
      assert.deepEqual(errors, []);
    },
  );
}

for (const runtime of ["node", "go"]) {
  test(
    runtime +
      " repairs an unavailable assignment with keyboard focus and can discard without losing the original",
    async (t) => {
      const design = await require("../domain-fixture.cjs")(runtime);
      const { editor } = require("./fixture-editor.cjs");
      const { page, main, b, open, snapshot } = await editor(t, design, { prefix: "assignment" });
      await open("actions&module=invoice");
      const saved = () =>
        page.evaluate(
          () =>
            JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.customActions.escalate,
        );
      const original = await saved();
      await b("Edit action escalate").waitFor();
      // A persisted design with an unavailable field is rejected on import.
      // Exercise the editor's defensive branch separately without saving
      // or presenting this as a successful import of an invalid design.
      const stale = structuredClone(design);
      stale.modules[0].fields = stale.modules[0].fields.filter((f) => f.name !== "priority");
      const { readDesign } = await import("../../gui/web/design.mjs");
      assert.throws(() => readDesign(JSON.stringify(stale)), /writable field for priority/);
      await main
        .locator(".domain-workbench")
        .first()
        .evaluate(async (root, design) => {
          const { renderDomain } = await import("/domain.js");
          root.replaceChildren();
          const selected = design.modules[0];
          await renderDomain({
            root,
            selected,
            design,
            view: "actions",
            moduleChoices: () => [{ title: selected.name, m: selected }],
            signal: new AbortController().signal,
          });
        }, stale);
      await b("Edit action escalate").press("Enter");
      const edit = page.getByRole("dialog", { name: "Edit action", exact: true });
      const warning = edit.getByText("The field priority is unavailable.", { exact: false });
      await warning.waitFor();
      await b("Save action", edit).press("Enter");
      await edit.getByText("Review the assignment to priority.", { exact: true }).waitFor();
      await b("Remove assignment 1", edit).press("Enter");
      await warning.waitFor({ state: "hidden" });
      const add = b("Add assignment", edit);
      assert.equal(
        await add.evaluate((el) => el === document.activeElement),
        true,
        "Return focus to Add assignment after removing a missing target",
      );
      await page.keyboard.press("Enter");
      await edit.getByRole("button", { name: /^Target field 1 · / }).waitFor();
      assert.equal((await edit.getByRole("alert").allTextContents()).join("").trim(), "");
      await snapshot(runtime + "-repaired");
      await page.keyboard.press("Escape");
      const guard = page.getByRole("dialog", { name: "Discard edits?", exact: true });
      await b("Keep editing", guard).press("Enter");
      await edit.getByRole("button", { name: /^Target field 1 · / }).waitFor();
      await page.keyboard.press("Escape");
      await b("Discard edits", guard).press("Enter");
      await edit.waitFor({ state: "hidden" });
      assert.deepEqual(await saved(), original);
      assert.deepEqual(original.set, { priority: { literal: "high" } });
    },
  );
}

for (const runtime of ["node", "go"]) {
  test(
    runtime + " confirms a single field reassignment and restores its value after reopening",
    async (t) => {
      const design = await require("../domain-fixture.cjs")(runtime);
      const { editor } = require("./fixture-editor.cjs");
      const { page, main, open, b, narrow, snapshot } = await editor(t, design, { prefix: "assigned" });
      const start = b("Edit action escalate");
      const edit = page.getByRole("dialog", { name: "Edit action", exact: true });
      const field = edit.getByRole("button", { name: /^Target field 1 · / });
      const source = edit.getByRole("button", { name: /^Value source 1 · / });
      const selected = () =>
        page.evaluate(
          () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.customActions,
        );
      await open("actions&module=invoice");
      await start.waitFor();
      const original = await selected();
      await page.setViewportSize({ width: 768, height: 754 });
      await start.click();
      assert.match(await field.innerText(), /priority/);
      await b("Remove assignment 1", edit).press("Enter");
      const add = b("Add assignment", edit);
      await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Add assignment");
      await snapshot(runtime + "-empty");
      await add.press("Enter");
      await field.waitFor();
      assert.ok(await field.evaluate((el) => el === document.activeElement));
      await field.press("Enter");
      await page.getByRole("option", { name: "checked · boolean", exact: true }).click();
      await source.press("Enter");
      await page.getByRole("option", { name: "Fixed value", exact: true }).click();
      const value = edit.getByRole("button", { name: /^Fixed value 1 · / });
      await value.press("Enter");
      await page.keyboard.press("Escape");
      assert.ok(await value.evaluate((el) => el === document.activeElement));
      await narrow();
      await value.press("Enter");
      await page.getByRole("option", { name: /^true$/i }).click();
      await snapshot(runtime + "-edited");
      const group = edit.locator(".domain-assignment > .domain-group").first();
      const aligned = await group.evaluate((node) => {
        const label = node.querySelector(".domain-label").getBoundingClientRect();
        const action = node.querySelector("button").getBoundingClientRect();
        return (
          label.right <= action.left &&
          Math.abs(label.y + label.height / 2 - action.y - action.height / 2) < 1
        );
      });
      assert.equal(
        aligned,
        true,
        "The assignment heading shares its row with Remove at 320px and doubled text",
      );
      const [cancelHeight, saveHeight] = await edit
        .locator("footer")
        .last()
        .locator("button")
        .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().height));
      assert.ok(cancelHeight > 0 && cancelHeight === saveHeight);
      await b("Save action", edit).press("Enter");
      const approval = page.getByRole("dialog", { name: "Save action", exact: true });
      await approval.waitFor();
      assert.match(await approval.innerText(), /Remove 1 · priority/);
      assert.match(await approval.innerText(), /checked ← true/i);
      assert.deepEqual(await selected(), original);
      await b("Apply action", approval).press("Enter");
      await edit.waitFor({ state: "hidden" });
      await page.waitForFunction(
        () =>
          JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.customActions.escalate.set
            .checked === true,
      );
      await page.reload();
      await start.waitFor();
      const after = await selected();
      const { escalate, ...others } = after;
      const { escalate: previous, ...rest } = original;
      assert.deepEqual(others, rest);
      assert.deepEqual(escalate.set, { checked: true });
      assert.equal(escalate.permission, previous.permission);
      await start.press("Enter");
      assert.match(await field.innerText(), /checked/);
      assert.match(await value.innerText(), /true/i);
      await page.keyboard.press("Escape");
      await edit.waitFor({ state: "hidden" });
      assert.equal(await main.locator("h1").innerText(), "Business actions");
    },
  );
}
