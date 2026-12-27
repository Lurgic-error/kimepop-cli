const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const prepare = require("../../scripts/gui-live/comparison-fixture.cjs");

test(
  "Storage comparison shows pending, verified and missing indexes without changing the saved database",
  {
    timeout: 240000,
  },
  async (t) => {
    const { root, install, drop, snapshot } = await prepare(t, "node", "sqlite");
    const server = await host({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const origin = "http://127.0.0.1:" + server.address().port;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(45000);
    const chosen = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
    assert.equal(chosen.status(), 200);
    const { session } = await chosen.json();
    const errors = [];
    let comparisons = 0;
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (req) => {
      if (req.method() !== "POST") return;
      const route = new URL(req.url()).pathname;
      if (route === "/fields/revision") {
        const body = req.postDataJSON();
        if (!body.compareOnly || !body.wholeProject || !body.settings) errors.push("scope");
        comparisons++;
      }
      if (["/fields/apply", "/apply", "/generate", "/numbers/apply"].includes(route)) errors.push("write");
    });
    const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
    const trigger = button("Compare versions");
    const drawer = page.getByRole("dialog", { name: "Schema comparison" });
    const search = page.getByRole("searchbox", { name: "Search dictionary" });
    const capture = async (label) => {
      assert.ok(!/kp_ix_|kp_documents|CREATE INDEX|:\/\/|[a-f0-9]{64}/i.test(await drawer.innerText()));
      assert.deepEqual(
        await drawer.evaluate((el) =>
          [el, ...el.querySelectorAll("dl,dd,button,header")]
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => [e.tagName, e.clientWidth, e.scrollWidth]),
        ),
        [],
      );
      assert.ok(
        await drawer.evaluate((el) => {
          const rects = [...el.querySelectorAll(".data-actions button")].map((e) => e.getBoundingClientRect());
          return rects.every((a) => rects.every((b) => a.top !== b.top || a.height === b.height));
        }),
        "Sibling controls match height",
      );
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, label + ".png") });
    };
    await page.goto(origin + "/?view=migrations#project=" + session);
    await search.waitFor();
    assert.equal(await trigger.count(), 1, "Compare versions is available for SQLite");
    assert.equal(comparisons, 0);
    await search.fill("product.region");
    const before = await snapshot();
    await trigger.press("Enter");
    await drawer.getByText("Indexes awaiting installation", { exact: true }).waitFor();
    assert.match(await drawer.innerText(), /1 pending installation/);
    await capture("pending-wide");
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    assert.ok(await trigger.evaluate((e) => e === document.activeElement));
    assert.ok(before === (await snapshot()));
    await install();
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 768, height: 760 });
    await trigger.click();
    await drawer.getByText("Saved revisions match", { exact: true }).waitFor();
    assert.match(await drawer.innerText(), /1 matched/);
    await capture("verified-dark");
    await drop();
    const after = await snapshot();
    await button("Compare again", drawer).click();
    await drawer.getByText("Physical indexes differ", { exact: true }).waitFor();
    assert.match(await drawer.innerText(), /1 missing/);
    assert.equal(await drawer.getByText("product", { exact: true }).count(), 1);
    assert.match(await drawer.innerText(), /No approval issued/);
    await capture("missing-dark");
    await page.setViewportSize({ width: 320, height: 520 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await page.emulateMedia({ forcedColors: "active" });
    await button("Review indexes", drawer).focus();
    await capture("missing-forced");
    await button("Review indexes", drawer).press("Enter");
    await page.waitForURL((u) => u.searchParams.get("view") === "indexes");
    assert.equal(new URL(page.url()).searchParams.get("module"), "product");
    await page.goBack();
    await search.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent.includes("Compare versions"));
    assert.equal(await search.inputValue(), "product.region");
    assert.equal(comparisons, 3, "Back must not repeat the check");
    assert.deepEqual(errors, []);
    assert.ok(after === (await snapshot()));
  },
);
