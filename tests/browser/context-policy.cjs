const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
for (const runtime of ["node", "go"])
  test(
    runtime + " context access matrix reviews scopes, denies conflicts and retains policy on reload",
    async (t) => {
      const gui = await require("../../gui/server")({ port: "0", chooseFolder: null });
      t.after(() => gui.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(6500);
      const btn = (name) => page.getByRole("button", { name, exact: true }).last();
      const field = (name) => page.getByLabel(name, { exact: true });
      const click = (name) => btn(name).click();
      const choose = async (name, value) => {
        await page.getByRole("button", { name: new RegExp("^" + name + " · ") }).press("Enter");
        await page.getByRole("option", { name: value, exact: true }).press("Enter");
      };
      const url = "http://127.0.0.1:" + gui.address().port;
      if (runtime === "node") {
        await page.goto(url + "/?module=category&view=fields");
        await click("Node.js");
        await page.getByRole("button", { name: "Node.js", pressed: true }).waitFor();
      }
      await page.goto(url + "/?module=category&view=permissions");
      await click("Add access rule");
      await field("Rule name").fill("caseReaders");
      await field("Tenant code").fill("north");
      await field("Organization code").fill("records");
      await field("Required role").fill("clerk");
      await field("Required purpose").fill("inspect");
      await field("Find, list and lookup").check();
      await field("Effective until").fill("2025");
      await click("Review rule");
      await page.getByRole("alert").filter({ hasText: /UTC/ }).waitFor();
      await field("Effective until").fill("2099-01-01T00:00:00Z");
      await choose("Record condition", "Assigned to record");
      await click("Review rule");
      await click("Apply rule");
      await page.reload();
      await btn("Edit access rule caseReaders").waitFor();
      await click("Add access rule");
      await field("Rule name").fill("suspended");
      await field("Required role").fill("suspended");
      await choose("Effect", "Deny");
      await field("Find, list and lookup").press("Space");
      assert.ok(await field("Find, list and lookup").isChecked());
      await click("Review rule");
      await page.getByText(/overlapping operations with caseReaders/).waitFor();
      await click("Apply rule");
      await click("Restrict field");
      await field("Field read permission").fill("category:privateRead");
      await field("Field write permission").fill("category:privateWrite");
      await click("Review field access");
      await click("Apply field access");
      await page.reload();
      await page.getByText("category:privateRead", { exact: true }).waitFor();
      await click("Preview access");
      await field("Synthetic grants").fill("tenant:north organization:records role:clerk purpose:inspect");
      await click("Check access");
      await page.getByText("Deny · No matching rule", { exact: true }).waitFor();
      await field("Assigned to this record").check();
      await click("Check access");
      await page.getByText("Allow · caseReaders", { exact: true }).waitFor();
      await field("Synthetic grants").fill(
        "tenant:north tenant:west organization:records role:clerk purpose:inspect",
      );
      await click("Check access");
      await page.getByText("Deny · Missing or conflicting scope", { exact: true }).waitFor();
      await field("Synthetic grants").fill(
        "tenant:north organization:records role:clerk purpose:inspect role:suspended",
      );
      await click("Check access");
      await page.getByText("Deny · suspended", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      assert.ok(await btn("Preview access").evaluate((el) => el === document.activeElement));
      await click("Edit access rule caseReaders");
      for (const width of [1807, 768, 320]) {
        await page.setViewportSize({ width, height: 740 });
        await page.emulateMedia({ colorScheme: width === 768 ? "light" : "dark" });
        await page.evaluate(
          (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"),
          width,
        );
        assert.ok(
          await page
            .locator("dialog[open]")
            .last()
            .evaluate((d) => d.scrollWidth <= d.clientWidth + 1),
        );
        await btn("Review rule").scrollIntoViewIfNeeded();
      }
      await field("Required role").fill("different");
      await page.keyboard.press("Escape");
      await click("Discard edits");
      await click("Edit access rule caseReaders");
      assert.equal(await field("Required role").inputValue(), "clerk");
    },
  );
