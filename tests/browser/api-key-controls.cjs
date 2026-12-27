const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { fixture } = require("../fixtures/privacy-inventory.cjs");
const { controls, button } = require("../fixtures/operation-controls.cjs");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;

test(
  "Go API key file guides, signed selection and registry recovery never copy credentials or repeat an issue",
  { skip: !go, timeout: 145000 },
  async (t) => {
    const { gui, run, revision, root } = await fixture(t, "go");
    const { page, open, dialog, errors, press, observe, copied, dropRead, shot } = await controls(t, gui);
    const main = page.locator("main");
    const actions = [];
    page.on("request", (r) => {
      if (r.url() === gui.origin + "/api-keys" && r.method() === "POST")
        actions.push(r.postDataJSON().action);
    });
    const denied = await dropRead("list", "/api-keys");
    await open("api-keys", "Refresh registry");
    await denied();
    assert.equal(await button(page, "Issue key").count(), 0);
    // The public list must reflect the same service revision as the shell.
    // Change only the private synthetic service while its initial read is down.
    run("m", "district", "-f", "name:string!");
    const next = (await gui.request("/project")).revision;
    assert.ok(next !== revision);
    await observe("list", () => press("Refresh registry"), "/api-keys");
    await main.getByText("Service changed", { exact: true }).waitFor();
    assert.equal(await button(page, "Issue key").count(), 0);
    await page.setViewportSize({ width: 768, height: 780 });
    await page.emulateMedia({ colorScheme: "dark" });
    await shot("keys-reload");
    await press("Reload service");
    await button(main, "Registry files").waitFor();
    assert.ok(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("project") === gui.session);
    const summary = () => gui.request("/api-keys", { action: "list" });
    const initial = await summary();
    assert.equal(initial.edition, 0);
    assert.ok(initial.revision === next);
    assert.ok(initial.grants.includes("district:read"));
    const relative = path.join(createHash("sha256").update(root).digest("hex"), "machine-keys");
    const base = path.join(process.env.KIMEPOP_GUI_HOME, relative);
    const shown = path.join("$KIMEPOP_GUI_HOME", relative);
    assert.ok(initial.folder === shown);
    await press("Registry files", main);
    await page.setViewportSize({ width: 320, height: 700 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    for (const forcedColors of ["none", "active"]) {
      await page.emulateMedia({ forcedColors });
      const copy = button(dialog, "Copy folder path");
      await copy.scrollIntoViewIfNeeded();
      assert.ok(
        await dialog.evaluate((box) =>
          [box, ...box.querySelectorAll(".body,footer,button")].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
        ),
      );
      await copy.click({ trial: true });
      await shot("keys-guide-" + forcedColors);
    }
    await copied(button(dialog, "Copy folder path"), path.join(shown, "import"));
    await press("Close guide", dialog);
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await button(main, "Registry files").evaluate((b) => b === document.activeElement));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ forcedColors: "none", colorScheme: "light" });
    assert.equal(actions.filter((a) => a === "apply").length, 0);
    run(
      "api-key",
      "issue",
      "previous",
      "--ttl",
      "8h",
      "--permissions",
      "claim:read",
      "--output",
      path.join(base, "stock"),
    );
    fs.copyFileSync(path.join(base, "stock", "registry.json"), path.join(base, "import", "registry.json"));
    await page.reload();
    await press("Review import", main);
    await button(dialog, "Import 1 key").waitFor();
    await dialog.getByText("previous", { exact: true }).waitFor();
    assert.equal((await summary()).keys.length, 0);
    await observe("apply", () => press("Import 1 key", dialog), "/api-keys");
    await main.getByText("API keys imported", { exact: true }).waitFor();
    assert.deepEqual(
      (await summary()).keys.map((k) => k.id),
      ["previous"],
    );
    await copied(button(main, "Copy folder path"), path.join(shown, "revisions", "1"));
    const filter = main.getByRole("searchbox", { name: "Find API keys" });
    await filter.fill("no-key-matches");
    await main.getByText("No matching keys", { exact: true }).waitFor();
    await button(main, "Clear filter").click();
    assert.equal(await filter.inputValue(), "");
    assert.ok(await filter.evaluate((el) => el === document.activeElement));
    await copied(button(main, "Copy key ID for previous"), "previous");
    await press("Issue key", main);
    await dialog.getByRole("textbox", { name: "Key ID" }).fill("north");
    await dialog.getByRole("checkbox", { name: "district:read", exact: true }).press("Space");
    const signed = dialog.getByRole("checkbox", { name: "Require signed requests", exact: true });
    assert.ok(await signed.isChecked());
    await signed.press("Space");
    const standard = await observe("review", () => press("Review key", dialog), "/api-keys");
    assert.equal(standard.signed, false);
    await press("Back to edit", dialog);
    assert.equal(await signed.isChecked(), false);
    assert.equal((await summary()).edition, 1);
    await signed.press("Space");
    const review = await observe("review", () => press("Review key", dialog), "/api-keys");
    assert.equal(review.signed, true);
    assert.deepEqual(review.permissions, ["district:read"]);
    await observe("apply", () => press("Issue 1 key", dialog), "/api-keys");
    await main.getByText("API key issued", { exact: true }).waitFor();
    const saved = await summary();
    assert.equal(saved.edition, 2);
    assert.equal(saved.keys.length, 2);
    const issued = saved.keys.find((k) => k.id === "north");
    assert.ok(issued?.signed);
    assert.deepEqual(issued.permissions, ["district:read"]);
    for (const name of ["registry.json", "client.json"]) {
      const entry = fs.statSync(path.join(base, "revisions", "2", name));
      assert.ok(entry.size > 0);
      assert.equal(entry.mode & 0o077, 0);
    }
    await copied(button(main, "Copy folder path"), path.join(shown, "revisions", "2"));
    await press("Registry files", main);
    await copied(button(dialog, "Copy folder path"), path.join(shown, "revisions", "2"));
    await press("Close guide", dialog);
    await dialog.waitFor({ state: "hidden" });
    await copied(button(main, "Copy key ID for north"), "north");
    assert.deepEqual(
      actions.filter((a) => a === "apply"),
      ["apply", "apply"],
    );
    assert.deepEqual(errors, []);
  },
);
