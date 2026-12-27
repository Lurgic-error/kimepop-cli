const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const project = require("../integration/account-fixture.cjs");
const gui = require("../../gui/server");

test(
  "the server console shows real launch progress before offering the ready API",
  { timeout: 300000 },
  async (t) => {
    const previous = process.env;
    process.env = { ...previous, KP_ACCOUNT_SQL: "sqlite", DB_DRIVER: "sqlite" };
    t.after(() => {
      process.env = previous;
    });
    const { root, dir } = await project(t);
    // Hold only this generated fixture at its actual route setup. Release it
    // after reading the page. The production API and readiness probe still run.
    const gate = path.join(dir, "continue");
    fs.appendFileSync(
      path.join(root, "src/app.js"),
      `
    const originalFactory = module.exports.createApp;
    module.exports.createApp = (...args) => {
      const app = originalFactory(...args);
      const until = Date.now() + 12000;
      const hold = new Int32Array(new SharedArrayBuffer(4));
      while (!require("node:fs").existsSync(${JSON.stringify(gate)}) && Date.now() < until)
        Atomics.wait(hold, 0, 0, 40);
      return app;
    };
  `,
    );
    const host = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => host.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 890 } });
    const errors = [];
    page.on("pageerror", () => errors.push("browser exception"));
    const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).last();
    const command = async (name) => {
      await button(name).click();
      await button(name, page.locator("dialog[open]").last()).press("Enter");
    };
    const base = "http://127.0.0.1:" + host.address().port;
    await page.goto(base + "/");
    await button("Open project").click();
    await button("Choose folder…").click();
    await button("Review changes").waitFor();
    await page.goto(base + "/?view=server" + new URL(page.url()).hash);
    await command("Start server");
    const progress = page.locator('.ops-badge[role="status"]').filter({ hasText: "Preparing routes" });
    try {
      await progress.waitFor({ timeout: 100000 });
      assert.equal(await button("Stop server").count(), 0);
      assert.equal(await button("Test API").count(), 0);
      const header = page.locator(".ops-page section > header").filter({ has: progress }).first();
      for (const [width, forced] of [
        [1440, false],
        [768, false],
        [320, false],
        [320, true],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 450 : 890 });
        await page.emulateMedia({
          colorScheme: width === 1440 ? "light" : "dark",
          forcedColors: forced ? "active" : "none",
          reducedMotion: "reduce",
        });
        await page.evaluate((w) => {
          document.documentElement.style.fontSize = w === 320 ? "200%" : "";
        }, width);
        assert.ok(
          await header.evaluate((el) =>
            [el, ...el.querySelectorAll(".ops-badge")].every((n) => n.scrollWidth <= n.clientWidth + 1),
          ),
          "Progress must fit in the header",
        );
        if (process.env.KP_EVIDENCE)
          await header.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "stage-" + width + (forced ? "-forced" : "") + ".png"),
          });
        if (width >= 768) {
          const offset = await header.evaluate((el) => {
            const center = (selector) => {
              const rect = el.querySelector(selector).getBoundingClientRect();
              return rect.y + rect.height / 2;
            };
            return Math.abs(center("h2") - center(".ops-badge"));
          });
          assert.ok(offset <= 1, "Align the title and launch progress when both fit at " + width + " px");
        }
      }
    } finally {
      fs.writeFileSync(gate, "continue");
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    await page.setViewportSize({ width: 1440, height: 890 });
    await button("Stop server").waitFor({ timeout: 30000 });
    await button("Test API").waitFor();
    assert.equal(await progress.count(), 0);
    const origin = (await page.locator(".ops-page").innerText()).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(origin);
    assert.equal((await fetch(origin + "/ready")).status, 200);
    assert.equal((await fetch(origin + "/docs.json")).status, 200);
    await command("Stop server");
    await button("Start server").waitFor();
    assert.deepEqual(errors, []);
  },
);
