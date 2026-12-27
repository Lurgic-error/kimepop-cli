const test = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const { unzipSync, strFromU8 } = require("fflate");
const gui = require("../../gui/server");

test(
  "the designer saves independent runtime choices and exports a mixed service workspace",
  { timeout: 150000 },
  async (t) => {
    const host = await gui({ port: "0", chooseFolder: null });
    t.after(() => host.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.name));
    page.setDefaultTimeout(7500);
    const button = (name, root = page) => root.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog").last();
    const form = page.getByRole("form");
    const choice = async (name, option, scope = dialog) => {
      await scope.getByRole("button", { name: new RegExp("^" + name + " · ") }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    const draft = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
    const capture = async (file) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, file + ".png") });
    };
    await page.goto("http://127.0.0.1:" + host.address().port + "/?view=services");
    await button("Standalone").click();
    await button("Create service").click();
    await form.getByLabel("Service name").fill("billing");
    await form.getByLabel("First module").fill("invoice");
    await choice("Service runtime", "Node.js", form);
    await choice("Service database", "SQLite", form);
    await capture("profile-select");
    await button("Continue", form).click();
    await button("Review service", form).click();
    await button("Create service", form).click();
    await form.waitFor({ state: "hidden" });
    assert.deepEqual((await draft()).serviceProfiles, [
      { name: "billing", runtime: "node", database: "sqlite" },
    ]);
    await page.reload();
    const row = page.locator(".service-row").filter({ hasText: "billing" });
    await row.getByText(/Node.js · SQLite/).waitFor();
    await capture("profile-mixed");
    await page.setViewportSize({ width: 768, height: 700 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await button("Configure billing", row).click();
    await choice("Service database", "MySQL");
    await page.keyboard.press("Escape");
    await button("Keep editing").click();
    await button("Save service", dialog).click();
    await row.getByText(/Node.js · MySQL/).waitFor();
    await capture("profile-tablet");
    const download = page.waitForEvent("download", { timeout: 90000 });
    await button("Generate project").click();
    const zip = unzipSync(fs.readFileSync(await (await download).path()));
    const json = (key) => JSON.parse(strFromU8(zip["inventory-api/" + key]));
    const services = json("services.json").services;
    const billing = services.find((s) => s.name === "billing");
    assert.equal(billing.database, "mysql");
    assert.equal(billing.runtime, "node");
    assert.deepEqual(billing.owns, ["invoice"]);
    assert.ok(services.find((s) => s.name === "identity" && s.runtime === "go" && s.identity));
    assert.ok(zip["inventory-api/services/inventory-api/go.mod"]);
    assert.equal(json("services/billing/package.json").kimepop.database, "mysql");
    assert.ok(json("services/identity/.kimepop/consumer-permissions.json").includes("invoice:read"));
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 320, height: 590 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await button("Configure billing", row).click();
    await capture("profile-zoom");
    await choice("Service runtime", "Project default (Go)");
    await button("Save service", dialog).click();
    await row.getByText(/Go · PostgreSQL/).waitFor();
    assert.equal((await draft()).serviceProfiles, undefined);
    assert.deepEqual(errors, []);
  },
);
