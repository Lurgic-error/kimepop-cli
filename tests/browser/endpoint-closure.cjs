const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
for (const runtime of ["go", "node"])
  test(
    runtime + " endpoint review can disable bulk separately, close all standard routes and reload",
    async (t) => {
      const { starter } = await import("../../gui/web/design.mjs");
      const server = await host({ port: "0", chooseFolder: null });
      t.after(() => server.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 920 },
        colorScheme: runtime === "node" ? "dark" : "light",
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(5500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const d = { ...starter(), runtime };
      d.modules[1].lockedViews = ["endpoints"];
      await page.addInitScript((value) => {
        if (!localStorage.getItem("kimepop.design.1"))
          localStorage.setItem("kimepop.design.1", JSON.stringify(value));
      }, d);
      const url = "http://127.0.0.1:" + server.address().port + "/?view=endpoints&module=";
      await page.goto(url + "product");
      const b = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => b(name).press("Enter");
      const dlg = page.getByRole("dialog");
      const control = dlg.getByRole("checkbox", { name: "Enable bulk writes", exact: true });
      const settings = () =>
        page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior);
      await click("Edit endpoints");
      await dlg.waitFor();
      assert.equal(await control.count(), 1);
      assert.equal(await control.isChecked(), true);
      await control.press("Space");
      await click("Review endpoints");
      await dlg.getByText("Bulk writes · Off", { exact: true }).waitFor();
      await click("Apply endpoints");
      await page.getByText("Bulk writes are disabled.", { exact: true }).waitFor();
      assert.equal((await settings()).bulk, false);
      assert.ok((await settings()).actions.includes("create"));
      await page.reload();
      await click("Edit endpoints");
      assert.equal(await control.isChecked(), false);
      for (const name of [
        "Find",
        "List",
        "Create",
        "Update",
        "Archive",
        "Restore",
        "Delete",
        "Change status",
      ]) {
        await dlg.getByRole("checkbox", { name, exact: true }).press("Space");
      }
      await click("Review endpoints");
      await dlg.getByText("product · 0 enabled operations", { exact: true }).waitFor();
      await click("Apply endpoints");
      await page.reload();
      await page.getByText("All standard endpoints are disabled.", { exact: true }).waitFor();
      assert.deepEqual((await settings()).actions, []);
      assert.equal((await settings()).bulk, false);
      await page.goto(url + "category");
      await page.getByText(/A new build keeps standard endpoints and bulk writes disabled/).waitFor();
      assert.equal(await b("Edit endpoints").count(), 0);
      assert.deepEqual(errors, []);
    },
  );
