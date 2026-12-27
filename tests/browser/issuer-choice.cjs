const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const { unzipSync, strFromU8 } = require("fflate");
const gui = require("../../gui/server");

test(
  "standalone Node identity is selectable for Go drafts and existing projects without moving accounts",
  { timeout: 150000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-choice-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const consumer = path.join(dir, "warehouse");
    const go = (cwd, ...args) =>
      execFileSync(process.env.KIMEPOP_GO || "kimepop-go", args, { cwd, stdio: "pipe" });
    go(dir, "new", "warehouse", "--db", "sqlite");
    go(consumer, "m", "product", "-f", "name:string!");
    const spec = path.join(consumer, "internal/modules/product/product.spec.json");
    const before = fs.readFileSync(spec);
    const host = await gui({ port: "0", chooseFolder: async () => consumer });
    // A missing optional browser must not leave the loopback server running.
    t.after(() => host.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const btn = (name, inPage = page) => inPage.getByRole("button", { name, exact: true });
    const choice = async (from, to) => {
      await btn(from).click();
      await page.getByRole("option", { name: to, exact: true }).click();
    };
    const download = async (name) => {
      const out = page.waitForEvent("download", { timeout: 55000 });
      await btn(name).click();
      const items = unzipSync(fs.readFileSync(await (await out).path()));
      const dialog = page.getByRole("dialog").last();
      await dialog.getByText("Project generated", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      return items;
    };
    const proof = async (label) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "node-issuer-" + label + ".png"),
          fullPage: true,
        });
    };
    await page.goto("http://127.0.0.1:" + host.address().port + "/?view=services");
    await btn("Standalone").click();
    await btn("IAM runtime · Go").press("Enter");
    await page.getByRole("option", { name: "Node.js", exact: true }).press("Enter");
    await btn("IAM database · MongoDB").waitFor();
    assert.ok(await btn("IAM runtime · Node.js").evaluate((e) => document.activeElement === e));
    await choice("IAM database · MongoDB", "MySQL");
    await page.reload();
    await btn("IAM runtime · Node.js").waitFor();
    await btn("Configure IAM").click();
    const dialog = page.getByRole("dialog");
    await btn("IAM runtime · Node.js", dialog).waitFor();
    await btn("IAM database · MySQL", dialog).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await proof("draft");
    const draft = await download("Generate project");
    const manifest = JSON.parse(strFromU8(draft["inventory-api/services.json"]));
    assert.deepEqual(
      manifest.services.map((s) => [s.runtime, s.database, s.identity]),
      [
        ["go", "postgres", false],
        ["node", "mysql", true],
      ],
    );
    await btn("Open project").click();
    await btn("Choose folder…").click();
    await btn("Review changes").waitFor();
    await btn("Console", page.locator("#rail")).click();
    await page.locator('[data-view="services"]').first().click();
    await choice("IAM runtime · Go", "Node.js");
    await choice("IAM database · MongoDB", "SQLite");
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 768, height: 920 });
    await proof("existing");
    const issued = await download("Export standalone IAM");
    const read = (file) => strFromU8(issued["identity/" + file]);
    assert.equal(JSON.parse(read("package.json")).kimepop.database, "sqlite");
    const grants = JSON.parse(read(".kimepop/consumer-permissions.json"));
    assert.ok(grants.includes("product:read") && grants.includes("product:create"));
    assert.ok(grants.every((g) => /^product:[a-zA-Z]+$/.test(g)));
    assert.ok(read("src/modules/roles/_generated/permissions.registry.js").includes('"product:read"'));
    assert.deepEqual(fs.readFileSync(spec), before);
    assert.equal(fs.existsSync(path.join(consumer, "internal/modules/users")), false);
    assert.deepEqual(errors, []);
  },
);
