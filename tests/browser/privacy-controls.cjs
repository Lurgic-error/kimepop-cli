const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture, runtimes } = require("../fixtures/privacy-inventory.cjs");
const { service, samples, url } = require("../fixtures/privacy-input.cjs");
const { controls, button } = require("../fixtures/operation-controls.cjs");

for (const runtime of runtimes)
  test(
    runtime + " privacy retries the inventory, returns to the selected page and clears a no-match filter",
    async (t) => {
      const { gui, run } = await fixture(t, runtime);
      const fields = Array.from({ length: 31 }, (_, i) => "price" + (i + 1) + ":integer").join(",");
      run("m", "stock", "-f", "title:string!," + fields);
      const { page, open, press, observe, dropRead, errors } = await controls(t, gui);
      const lost = await dropRead("inventory", url);
      await open("privacy", "Retry");
      await lost();
      const recovered = await observe("inventory", () => press("Retry", page.locator("main")), url);
      assert.ok(recovered.revision === (await gui.request("/project")).revision);
      const main = page.locator(".privacy-report");
      const note = main.locator("summary").filter({ hasText: "How fields are identified" });
      await note.press("Enter");
      assert.match(await note.locator("..").innerText(), /never reads records/);
      await note.press("Enter");
      assert.equal(await note.locator("..").evaluate((d) => d.open), false);
      const search = main.getByRole("searchbox", { name: "Search fields", exact: true });
      await search.fill("stock.price");
      const rows = main.locator("tbody tr");
      const keys = main.locator("tbody code");
      const pageOne = await keys.allTextContents();
      assert.equal(pageOne.length, 25);
      const first = rows.first().getByRole("checkbox");
      await first.check();
      await press("Next", main);
      assert.equal(await rows.count(), 6);
      assert.match(await main.innerText(), /1 selected on other pages/);
      await button(main, "Previous").click();
      assert.deepEqual(await keys.allTextContents(), pageOne);
      assert.ok(await first.isChecked());
      await press("Clear selection", main);
      await search.fill("nothing-found-for-this-filter");
      await main.getByText("No matching fields.", { exact: true }).waitFor();
      await press("Clear filters", main);
      assert.equal(await search.inputValue(), "");
      assert.ok(await search.evaluate((el) => el === document.activeElement));
      assert.equal(await rows.count(), 25);
      assert.ok((await keys.allTextContents()).some((k) => !k.startsWith("stock.price")));
      assert.deepEqual(errors, []);
    },
  );

test(
  "Go file requirements reflect the selected module and private picker bytes reach only the approved report",
  {
    skip: !(process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO),
  },
  async (t) => {
    const { gui, root, revision, operation } = await service(t);
    const { page, dialog, open, press, observe, errors } = await controls(t, gui);
    const sent = [];
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url() === gui.origin + url) sent.push(req.postDataJSON().action);
    });
    await open("privacy", "Review a file");
    await press("Review a file");
    await dialog.getByRole("button", { name: /^Module · / }).press("Enter");
    await dialog.getByRole("option", { name: "survey", exact: true }).press("Enter");
    const disclosure = dialog.locator("summary").filter({ hasText: "File requirements" });
    await disclosure.click();
    const copy = await disclosure.locator("..").innerText();
    assert.match(copy, /1–10,000 records/);
    assert.match(copy, /Public fields for survey/);
    for (const name of Object.keys(samples[0])) assert.ok(copy.includes(name));
    await disclosure.press("Enter");
    const file = path.join(path.dirname(root), "synthetic-selection.json");
    fs.writeFileSync(file, JSON.stringify(samples), { mode: 0o600 });
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      press("Choose JSON file", dialog),
    ]);
    assert.equal(chooser.isMultiple(), false);
    await chooser.setFiles(file);
    await dialog.getByText(path.basename(file), { exact: true }).waitFor();
    assert.deepEqual(sent, ["inventory"]);
    const consent = dialog.getByRole("checkbox", { name: /I have approval/ });
    assert.ok(!(await consent.isChecked()));
    await consent.press("Space");
    const body = await observe("discover", () => press("Run report", dialog), url);
    assert.ok(JSON.stringify(body.input) === JSON.stringify(operation("discover").input));
    assert.equal(body.module, "survey");
    assert.ok(body.revision === revision);
    assert.equal(body.approved, true);
    assert.ok(!JSON.stringify(body).includes(path.basename(file)));
    const [download] = await Promise.all([page.waitForEvent("download"), press("Download JSON", dialog)]);
    assert.equal(download.suggestedFilename(), "survey-discover.json");
    assert.deepEqual(JSON.parse(fs.readFileSync(await download.path(), "utf8")), [
      { field: "memo", classification: "unclassified", detectors: ["email"] },
    ]);
    assert.deepEqual(sent, ["inventory", "discover"]);
    require("../../scripts/acceptance/control-receipt.cjs").confirm("privacy-json");
    assert.equal(
      await page.evaluate(() =>
        JSON.stringify([sessionStorage, localStorage]).includes("synthetic-selection.json"),
      ),
      false,
    );
    assert.deepEqual(errors, []);
  },
);
