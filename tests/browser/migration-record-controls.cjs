const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require("node:path");
const fs = require("node:fs");
const { databaseControls, button } = require("../fixtures/database-controls.cjs");
const { controls } = require("../fixtures/operation-controls.cjs");
const { host } = require("../fixtures/source-history.cjs");
const csvFixture = require("../field-csv-fixture.cjs");

async function choose(ui, label, option) {
  const { page, dialog } = ui;
  const trigger = dialog.getByRole("button", { name: new RegExp("^" + label + " · ") });
  await trigger.press("Enter");
  await page.getByRole("option", { name: option, exact: true }).click();
  await button(dialog, label + " · " + option).waitFor();
}
test("empty database keeps the selected field, literal false and trim transform without a write", async (t) => {
  const ui = await databaseControls(t, "go", {
    prepare({ run, root }) {
      const env = {
        DATABASE_URL: path.join(root, "review.db"),
        DB_DRIVER: "sqlite",
        KIMEPOP_MIGRATION_ACTOR: "test",
      };
      run(["migrate", "create", "baseline"], { env });
      run(["migrate", "apply"], { env });
    },
  });
  const { page, dialog, errors, open, press, waitFor, reply, app, sqlite } = ui;
  const preview = (label) => reply("/fields/preview", () => press(label, dialog));
  let writes = 0;
  page.on("request", (req) => {
    if (req.url() === app.origin + "/fields/apply") writes++;
  });
  await open("migrations", "Refresh history");
  await press("Review fields", page.locator("main"));
  const csv = await preview("CSV corrections");
  assert.equal(csv.cells ?? 0, 0);
  assert.equal(csv.template.trim().split(/\r?\n/).length, 1);
  assert.equal(csv.id, undefined);
  await waitFor(/No missing or invalid public fields/, dialog);
  await press("Back", dialog);
  await page.route(app.origin + "/fields/preview", (route) => route.abort("failed"), { times: 1 });
  await press("Preview migration", dialog);
  await waitFor("Review required", dialog);
  await press("Back", dialog);
  await press("Fill missing values", dialog);
  await choose(ui, "Destination field", "active · boolean");
  await choose(ui, "Value", "false");
  await press("Back", dialog);
  await press("Fill missing values", dialog);
  await button(dialog, "Value · false").waitFor();
  const filled = await preview("Preview fill");
  assert.equal(filled.id, undefined);
  await press("Edit rule", dialog);
  await button(dialog, "Value · false").waitFor();
  await press("Back", dialog);
  await press("Transform values", dialog);
  await choose(ui, "Change field", "notes · text");
  await choose(ui, "Operation", "Trim spaces and line breaks");
  await waitFor(/Remove leading and trailing/, dialog);
  await press("Back", dialog);
  await press("Transform values", dialog);
  await button(dialog, "Operation · Trim spaces and line breaks").waitFor();
  await choose(ui, "Change field", "active · boolean");
  await choose(ui, "Match exactly", "false");
  await choose(ui, "Replace with", "true");
  const transformed = await preview("Preview changes");
  assert.equal(transformed.id, undefined);
  await press("Edit rule", dialog);
  await button(dialog, "Match exactly · false").waitFor();
  await button(dialog, "Replace with · true").waitFor();
  await press("Back", dialog);
  await press("Cancel", dialog);
  await dialog.waitFor({ state: "hidden" });
  assert.equal(writes, 0);
  const db = sqlite();
  assert.equal(db.prepare("select count(*) n from kp_records").get().n, 0);
  assert.equal(db.prepare("select count(*) n from kp_audit").get().n, 0);
  db.close();
  assert.deepEqual(errors, []);
});

for (const runtime of ["go", "node"])
  test(
    runtime +
      " CSV picker returns to corrections, preserves submitted bytes and leaves a cancelled review unsaved",
    { timeout: 130000 },
    async (t) => {
      const original = { ...process.env };
      t.after(() => {
        process.env = original;
      });
      const { root, env, records, audit, invoke, fill, sample } = csvFixture(t, runtime === "go");
      process.env.DATABASE_URL = env.DATABASE_URL;
      process.env.KIMEPOP_GUI_HOME = env.KIMEPOP_GUI_HOME;
      const app = await host(root);
      t.after(() => app.close());
      const { page, dialog, open, press, errors, shot } = await controls(t, app);
      const prior = records();
      let uploads = 0,
        writes = 0;
      const text = fill(invoke(["--csv-template"]), sample);
      page.on("request", (r) => {
        if (r.method() !== "POST") return;
        if (r.url() === app.origin + "/fields/apply") writes++;
        if (r.url() === app.origin + "/fields/preview" && r.postDataJSON().format === "csv") {
          const submitted = r.postDataJSON();
          assert.equal(
            submitted.csv === text,
            true,
            "Local file and the reviewed payload match byte-for-byte",
          );
          assert.equal(submitted.target, "ticket");
          uploads++;
        }
      });
      await open("migrations", "Refresh history");
      await press("Review fields", page.locator("main"));
      await press("Preview migration", dialog);
      await button(dialog, "Review corrections").waitFor();
      await press("Back", dialog);
      await press("CSV corrections", dialog);
      const [picker] = await Promise.all([
        page.waitForEvent("filechooser"),
        button(dialog, "Choose CSV").click(),
      ]);
      assert.equal(picker.isMultiple(), false);
      const file = path.join(path.dirname(root), "fixture.csv");
      fs.writeFileSync(file, text, { mode: 0o600, flag: "wx" });
      await picker.setFiles(file);
      await dialog.getByText(/fixture\.csv/).waitFor();
      await press("Review CSV", dialog);
      await dialog.getByText(/6 corrections.+2 records/).waitFor();
      assert.equal(uploads, 1);
      assert.ok(await button(dialog, "Apply backfill").isDisabled());
      assert.doesNotMatch(await dialog.innerText(), /never-export|valid title|archived title/);
      await shot("csv-picker-" + runtime);
      await press("Back", dialog);
      await press("Back", dialog);
      await press("Discard corrections", dialog);
      await button(dialog, "CSV corrections").waitFor();
      await press("Cancel", dialog);
      await dialog.waitFor({ state: "hidden" });
      const state = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, history.state]));
      assert.equal(state.includes("fixture.csv") || state.includes("hello,"), false);
      assert.equal(writes, 0);
      assert.deepEqual(records(), prior);
      assert.equal(audit(), 0);
      assert.deepEqual(errors, []);
    },
  );
