const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");
const { host } = require("../fixtures/source-history.cjs");
const { controls, button } = require("../fixtures/operation-controls.cjs");

test(
  "a rejected private file comparison can reload corrected bytes without sending or reserving an object",
  {
    skip: !process.env.KIMEPOP_GUI_TEST_GO,
    timeout: 145000,
  },
  async (t) => {
    const { root, provision, source, bytes, seen, stateDir } =
      await require("../fixtures/archive-operator.cjs")(t);
    provision();
    fs.writeFileSync(source, Buffer.alloc(bytes.length));
    const app = await host(root);
    t.after(() => app.close());
    const { page, dialog, press, open, observe, errors } = await controls(t, app);
    const requests = [];
    const route = "/archive-operator";
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url() === app.origin + route) requests.push(r.postDataJSON().action);
    });
    const card = page.locator(".archive-operator section");
    await open("audit", "Review file lock");
    await press("Review file lock", card);
    const attempted = await observe("put", () => press("Lock 1 file", dialog), route);
    assert.equal(attempted.confirmed, true);
    await card.getByText(/File check failed before upload/).waitFor({ timeout: 65000 });
    assert.equal(await button(card, "Review file lock").count(), 0);
    fs.writeFileSync(source, bytes);
    await observe("review", () => press("Reload file", card), route);
    await button(card, "Review file lock").waitFor();
    await press("Review file lock", card);
    await button(dialog, "Lock 1 file").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await button(card, "Review file lock").evaluate((el) => el === document.activeElement));
    assert.equal(requests.filter((a) => a === "put").length, 1);
    assert.equal(seen.puts.length + seen.checks, 0);
    assert.ok(!fs.readdirSync(stateDir).some((name) => /^archive-[0-9a-f]+\.json$/.test(name)));
    assert.ok(fs.readFileSync(source).equals(bytes));
    assert.deepEqual(errors, []);
  },
);

for (const runtime of process.env.KIMEPOP_GO ? ["go", "node"] : ["node"])
  test(
    runtime + " a lost archive response can be checked or dismissed in place without another generation",
    { timeout: 170000 },
    async (t) => {
      const server = await require("../../gui/server")({ port: 0, chooseFolder: null });
      t.after(() => server.close());
      const origin = "http://127.0.0.1:" + server.address().port;
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 768, height: 850 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(18000);
      const { starter } = await import("../../gui/web/design.mjs");
      const draft = starter();
      draft.runtime = runtime;
      draft.database = "sqlite";
      draft.nodeDatabase = "sqlite";
      await page.addInitScript(
        (item) => localStorage.setItem("kimepop.design.1", JSON.stringify(item)),
        draft,
      );
      const errors = [],
        sends = [],
        reads = [],
        downloads = [];
      page.on("download", (d) => downloads.push(d));
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("request", (r) => {
        if (r.url() === origin + "/generate") sends.push(r.headers()["x-kimepop-generation"]);
        if (r.url() === origin + "/generation/status") reads.push(r.postDataJSON().id);
      });
      let release;
      const hold = new Promise((resolve) => {
        release = resolve;
      });
      await page.route(origin + "/generate", async (route) => {
        const response = await route.fetch({ timeout: 90000 });
        assert.equal(response.status(), 200);
        const bytes = await response.body();
        assert.ok(bytes.length > 2048 && bytes.readUInt32LE(0) === 0x04034b50);
        await response.dispose();
        await hold;
        await route.abort("failed");
      });
      await page.goto(origin + "/?view=overview");
      await button(page, "Generate project").first().click();
      const dialog = page.locator("dialog[open]").last();
      async function measure(state) {
        const actions = dialog.locator(".console-actions button");
        await actions.first().waitFor();
        for (const width of [1440, 768, 320]) {
          await page.setViewportSize({ width, height: width === 320 ? 700 : 850 });
          await page.emulateMedia({
            colorScheme: width === 1440 ? "light" : "dark",
            forcedColors: runtime === "node" && width === 320 ? "active" : "none",
          });
          await page.evaluate(
            (n) => (document.documentElement.style.fontSize = n === 320 ? "200%" : "100%"),
            width,
          );
          await actions.last().click({ trial: true });
          await actions.first().click({ trial: true });
          assert.ok(
            await dialog.evaluate((box) =>
              [box, ...box.querySelectorAll("button,.console-actions")].every(
                (el) => el.scrollWidth <= el.clientWidth + 1,
              ),
            ),
          );
          if (process.env.KP_EVIDENCE)
            await page.screenshot({
              path: require("node:path").join(
                process.env.KP_EVIDENCE,
                "archive-" + state + "-" + runtime + "-" + width + ".png",
              ),
            });
          const boxes = await actions.evaluateAll((items) =>
            items.map((el) => el.getBoundingClientRect().toJSON()),
          );
          assert.equal(boxes.length, 2);
          assert.equal(boxes[0].height, boxes[1].height);
          assert.ok(Math.abs(boxes[0].width - boxes[1].width) <= 1);
          if (width !== 320) assert.equal(boxes[0].top, boxes[1].top);
          else assert.equal(boxes[0].left, boxes[1].left);
          assert.ok(
            await dialog.evaluate(
              (box) => box.querySelector("h2").getBoundingClientRect().top >= box.getBoundingClientRect().top,
            ),
          );
          if (runtime === "node" && width === 320) {
            assert.ok(
              await dialog.evaluate((box) => {
                const head = box.querySelector("header");
                const body = box.querySelector(".body");
                return (
                  body.getBoundingClientRect().top - head.getBoundingClientRect().bottom === 1 &&
                  getComputedStyle(box).backgroundColor !== getComputedStyle(body).backgroundColor
                );
              }),
              "The header and scrollable body retain one visible divider in forced colors",
            );
          }
        }
        await page.setViewportSize({ width: 320, height: 480 });
        await actions.first().click({ trial: true });
        await actions.last().click({ trial: true });
        assert.ok(
          await dialog.evaluate(
            (box) => box.querySelector("h2").getBoundingClientRect().top >= box.getBoundingClientRect().top,
          ),
        );
        await page.setViewportSize({ width: 320, height: 700 });
      }
      try {
        await measure("progress");
      } finally {
        release();
      }
      const unknown = dialog.getByRole("heading", { name: "Outcome unknown", exact: true });
      await unknown.waitFor({ timeout: 95000 });
      const check = button(dialog, "Check status");
      await measure("status");
      assert.equal(sends.length, 1);
      assert.ok(sends[0]);
      assert.equal(downloads.length, 0);
      if (runtime === "go") {
        await check.press("Enter");
        await dialog.getByText(/archive was prepared/i).waitFor();
        await button(dialog, "Close result").click();
      } else {
        await page.route(origin + "/generation/status", (r) => r.abort("failed"), { times: 1 });
        await check.press("Enter");
        await dialog.getByText(/builder.*last generation/).waitFor();
        await button(dialog, "Dismiss result").click();
      }
      await dialog.waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 768, height: 850 });
      await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
      const summary = page.locator("#editor summary").filter({ hasText: "Project summary" });
      if (!(await summary.evaluate((el) => el.parentElement.open))) await summary.press("Enter");
      await button(page, "Generation history").press("Enter");
      const history = page.getByRole("dialog", { name: "Generation history" });
      await history
        .getByText(runtime === "go" ? "Prepared without transfer" : "Outcome unknown", { exact: true })
        .waitFor();
      assert.doesNotMatch(await history.innerText(), /Archive received|bytes/);
      assert.equal(sends.length, 1);
      assert.ok(reads.length > 0 && reads.every((id) => id === sends[0]));
      assert.equal(downloads.length, 0);
      assert.deepEqual(errors, []);
    },
  );
