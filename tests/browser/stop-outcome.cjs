// A real private Node project with a controlled disconnect error.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const fixture = require("../fixtures/project-record.cjs");

test(
  "a failed disconnect blocks a managed restart and leaves a safe receipt after reopening",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || process.platform === "win32",
    timeout: 150000,
  },
  async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-stop-error-"));
    const prior = process.env;
    const db = path.join(home, "test.db");
    process.env = {
      ...require("../../scripts/verify-gui.cjs").testEnvironment(prior, home),
      NODE_ENV: "test",
      APP_ENV: "development",
      AUTH_MODE: "dev",
      DB_DRIVER: "sqlite",
      DATABASE_URL: db,
      LOG_LEVEL: "silent",
    };
    t.after(() => {
      process.env = prior;
      fs.rmSync(home, { recursive: true, force: true });
    });
    const { root, open, url, send } = await fixture(t, "node");
    const file = path.join(root, "src/db.js");
    const stock = fs.readFileSync(file, "utf8");
    execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
    fs.appendFileSync(
      file,
      '\nconst disconnect=module.exports.disconnectDatabase;module.exports.disconnectDatabase=async()=>{await disconnect();throw Error("synthetic-driver-details")};\n',
    );
    await open();
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(18000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    const launch = async (name) => {
      await button(name).click();
      await page.getByRole("dialog").last().getByRole("button", { name, exact: true }).click();
    };
    await page.goto(url("server"));
    await launch("Start server");
    await button("Stop server").waitFor({ timeout: 40000 });
    await launch("Restart server");
    const history = page.getByRole("table", { name: "Run history" });
    const row = history.getByRole("row").filter({ hasText: "Restart server" });
    await row.getByText(/^(Failed|Passed)$/).waitFor({ timeout: 35000 });
    const receipt = await send("/operations", { action: "status" });
    assert.equal(receipt.server.status, "Stopped");
    assert.equal(receipt.runs[0].status, "Failed");
    assert.ok(!JSON.stringify(receipt).includes("synthetic-driver-details"));
    await page.reload();
    await row.getByText("Failed", { exact: true }).waitFor();
    await row.getByRole("button", { name: "Restart server", exact: true }).press("Enter");
    const details = page.getByRole("dialog", { name: "Run details" });
    await details.getByText(/clean shutdown/).waitFor();
    for (const width of [1440, 768, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 550 : 890 });
      await page.emulateMedia({
        colorScheme: width === 1440 ? "light" : "dark",
        forcedColors: width === 768 ? "active" : "none",
      });
      await page.evaluate(
        (size) => (document.documentElement.style.fontSize = size),
        width === 320 ? "200%" : "100%",
      );
      await details.getByText(/clean shutdown/).scrollIntoViewIfNeeded();
      assert.ok(await details.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "stop-error-" + width + ".png"),
          animations: "disabled",
        });
    }
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "hidden" });
    assert.ok(await row.getByRole("button").evaluate((el) => el === document.activeElement));
    // Reopen through a new session after the source repair. A hash change
    // alone does not create a new browser document.
    await page.goto("about:blank");
    fs.writeFileSync(file, stock);
    await open();
    await page.goto(url("server"));
    await launch("Start server");
    await button("Stop server").waitFor({ timeout: 40000 });
    await launch("Stop server");
    await history
      .getByRole("row")
      .filter({ hasText: "Stop server" })
      .getByText("Passed", { exact: true })
      .waitFor();
    assert.deepEqual(errors, []);
  },
);
