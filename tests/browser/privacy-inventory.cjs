const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { runtimes, fixture } = require("../fixtures/privacy-inventory.cjs");
async function equalHeights(elements) {
  const heights = await elements.evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().height));
  assert.equal(heights.length, 2);
  assert.ok(heights[0] > 0);
  assert.equal(heights[0], heights[1]);
}
test(
  "privacy keeps the reviewed page and discloses off-page selections, cancellation leaves no file",
  { timeout: 135000 },
  async (t) => {
    const { gui, file, saved } = await fixture(t, "node");
    const fields = Object.fromEntries(
      Array.from({ length: 31 }, (_, i) => ["price" + (i + 1), { type: "integer" }]),
    );
    fs.writeFileSync(
      file,
      saved.replace('"fields":{', '"fields":{' + JSON.stringify(fields).slice(1, -1) + ","),
    );
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(16000);
    const downloads = [];
    page.on("download", (d) => downloads.push(d));
    const b = (name, root = page) => root.getByRole("button", { name, exact: true });
    const filter = page.getByRole("searchbox", { name: "Search fields", exact: true });
    const surface = page.locator(".privacy-report");
    const visible = surface.getByRole("checkbox", { name: "Select visible fields" });
    await page.goto(gui.origin + "/?view=privacy#project=" + gui.session);
    await filter.fill("price");
    await visible.check();
    await b("Next").click();
    assert.equal(await surface.locator("tbody tr").count(), 6);
    assert.match(await surface.innerText(), /25 selected on other pages/);
    await visible.check();
    await b("Copy 31 paths").waitFor();
    await b("Field", surface).click();
    assert.match(await surface.innerText(), /6 selected on other pages/);
    await b("Next").click();
    await b("Console").first().press("Enter");
    await page.waitForURL(/view=console/);
    await page.goBack();
    await filter.waitFor();
    assert.equal(await filter.inputValue(), "price");
    assert.equal(await surface.locator("tbody tr").count(), 6);
    assert.equal(await surface.locator("tbody code").first().textContent(), "claim.price6");
    assert.equal(await b("Copy 31 paths").count(), 0);
    await page.setViewportSize({ width: 390, height: 800 });
    const sort = surface.getByRole("button", { name: /^Sort by/ });
    await sort.click();
    await page.getByRole("option", { name: "Field · A to Z", exact: true }).click();
    assert.equal(await surface.locator("tbody code").first().textContent(), "claim.price1");
    const box = surface.getByRole("checkbox", { name: "Select claim.price1", exact: true });
    await box.check();
    await b("Clear selection").press("Enter");
    assert.ok(await box.evaluate((el) => el === document.activeElement));
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    await page.route("**/source/privacy", async (r) => {
      const response = await r.fetch();
      await pending;
      await r.fulfill({ response }).catch(() => {});
    });
    const gen = b("Generate test data");
    await gen.click();
    const dialog = page.getByRole("dialog", { name: "Generate test data" });
    const submit = b("Download JSON", dialog);
    try {
      await submit.click();
      await dialog.getByText(/Preparing 5 rows/).waitFor();
      assert.ok(await submit.isDisabled());
      await b("Cancel", dialog).click();
      await dialog.waitFor({ state: "detached" });
    } finally {
      release();
    }
    await page.unrouteAll({ behavior: "wait" });
    assert.ok(await gen.evaluate((el) => el === document.activeElement));
    assert.deepEqual(downloads, []);
  },
);
for (const runtime of runtimes)
  test(
    runtime + " privacy inventory filters, sorts, copies and downloads only public synthetic records",
    { timeout: 210000 },
    async (t) => {
      const { gui, file, saved, g } = await fixture(t, runtime);
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(20000);
      const errors = [],
        traffic = [];
      page.on("pageerror", (err) => errors.push(err.name));
      page.on("request", (req) => {
        if (req.url().endsWith("/source/privacy")) traffic.push(req.postDataJSON()?.action);
      });
      if (process.env.KP_PRIVACY_AXE)
        await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
      // Protect the operator's system clipboard. Download assertions use real files.
      await page.addInitScript(() =>
        Object.defineProperty(navigator, "clipboard", {
          value: {
            async writeText(text) {
              window.cp = text;
            },
          },
        }),
      );
      const start = gui.origin + "/?view=console#project=" + gui.session;
      const b = (name, root = page) => root.getByRole("button", { name, exact: true });
      const shot = async (id) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + id + ".png") });
      };
      await page.goto(start);
      await page.getByRole("textbox", { name: "Find a tool", exact: true }).fill("fixtures");
      const open = b("Privacy inventory");
      await shot("entry");
      assert.ok(await open.count(), "privacy inventory missing in console");
      await open.press("Enter");
      const surface = page.locator(".privacy-report");
      const table = surface.getByRole("table", { name: "Public fields" });
      const rows = table.locator("tbody tr");
      const download = b("Generate test data");
      await table.waitFor();
      assert.match(page.url(), /view=privacy/);
      assert.equal(await rows.count(), 9);
      assert.doesNotMatch(await surface.innerText(), /privateKey|internalMemo|authored-example/);
      assert.equal(await surface.getByText("claim.contact.phone", { exact: true }).count(), 1);
      assert.match(await surface.innerText(), /2 .*hidden/i);
      const filter = surface.getByRole("searchbox", { name: "Search fields" });
      await b("Needs review", surface).press("Enter");
      assert.equal(await rows.count(), 2);
      await b("All fields", surface).click();
      const column = table.getByRole("columnheader", { name: "Field", exact: true });
      assert.equal(await column.getAttribute("scope"), "col");
      const check = surface.getByRole("checkbox", { name: "Select claim.email", exact: true });
      await check.check();
      await column.getByRole("button").click();
      assert.equal(await column.getAttribute("aria-sort"), "descending");
      assert.ok(await check.isChecked());
      await surface.getByRole("checkbox", { name: "Select claim.title", exact: true }).check();
      await b("Copy 2 paths").click();
      await page.waitForFunction(() => window.cp === "claim.title\nclaim.email");
      await filter.fill("nomatch");
      await surface.getByText(/No matching fields/).waitFor();
      assert.equal(await b("Copy 2 paths").count(), 0);
      await filter.fill("claim.title");
      await b("Copy claim.title").click();
      await page.waitForFunction(() => window.cp === "claim.title");
      await filter.fill("");
      for (const [width, scale, theme] of [
        [1440, 100, "light"],
        [1024, 100, "light"],
        [768, 100, "dark"],
        [320, 200, "light"],
        [768, 100, "forced"],
      ]) {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({
          colorScheme: theme === "dark" ? "dark" : "light",
          forcedColors: theme === "forced" ? "active" : "none",
        });
        await page.evaluate((p) => (document.documentElement.style.fontSize = p + "%"), scale);
        await download.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await shot(width + "-" + theme);
        if (width === 320) {
          const trigger = b("Field review · All fields", surface);
          await trigger.press("Enter");
          await page.getByRole("option", { name: "Needs review", exact:true }).click();
          assert.equal(await rows.count(), 2);
          await b("Field review · Needs review", surface).click();
          await page.getByRole("option", { name: "All fields", exact:true }).press("Enter");
          assert.equal(await rows.count(), 9);
          assert.ok(await trigger.evaluate(el => el === document.activeElement));
        } else await equalHeights(surface.locator(".privacy-tabs button:visible"));
        if (width >= 768) {
          await equalHeights(surface.locator(".privacy-tools > *"));
          assert.equal(
            await column.locator("button").evaluate((b) => getComputedStyle(b).borderWidth),
            "0px",
          );
          assert.equal(
            await filter.evaluate(
              (n) =>
                getComputedStyle(n).backgroundColor ===
                getComputedStyle(n.closest(".privacy-report")).backgroundColor,
            ),
            true,
          );
        } else {
          await rows.first().evaluate((el) => el.scrollIntoView({ block: "start" }));
          await shot("rows-320");
          const nameOnOneLine = await rows
            .first()
            .locator("code")
            .evaluate((code) => {
              const value = code.lastChild;
              const range = new Range();
              range.setStart(value, value.textContent.length - 5);
              range.setEnd(value, value.textContent.length);
              return (
                Math.round(range.getBoundingClientRect().height) <=
                Math.ceil(parseFloat(getComputedStyle(code).lineHeight))
              );
            });
          assert.ok(nameOnOneLine, "Break team.title between the module and field before splitting title");
        }
        const overflow = await surface.evaluate((el) =>
          [el, ...el.querySelectorAll("header, th, td, button, table, .privacy-tools")]
            .filter((o) => o.clientWidth > 0 && o.scrollWidth > o.clientWidth + 1)
            .map((o) => o.tagName + " " + o.scrollWidth + "/" + o.clientWidth),
        );
        assert.deepEqual(overflow, []);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        if (process.env.KP_PRIVACY_AXE && theme !== "forced") {
          const issues = await page.evaluate(async () =>
            (
              await axe.run(".privacy-report", {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              })
            ).violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
          );
          assert.deepEqual(issues, []);
          t.diagnostic(width + "px, " + scale + "% text, " + theme + ", axe passed");
        }
      }
      await page.setViewportSize({ width: 320, height: 710 });
      await page.emulateMedia({ forcedColors: "none" });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await download.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Generate test data" });
      const count = dialog.getByRole("spinbutton", { name: "Rows" });
      await count.fill("0");
      await b("Download JSON", dialog).click();
      await dialog
        .getByRole("alert")
        .filter({ hasText: /1.*10,000/ })
        .waitFor();
      await count.fill("3");
      await shot("dialog-320");
      assert.equal(await dialog.evaluate((d) => d.clientWidth < d.scrollWidth - 1), false);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.ok(await download.evaluate((b) => b === document.activeElement));
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      await filter.fill("email");
      await download.click();
      const pick = dialog.getByRole("button", { name: /^Module ·/ });
      await pick.press("Enter");
      await page.keyboard.press("Escape");
      assert.ok(await pick.evaluate((b) => document.activeElement === b));
      await pick.click();
      await page.getByRole("option", { name: "claim", exact: true }).click();
      await count.fill("3");
      await equalHeights(dialog.locator("footer button"));
      await shot("generate");
      const [transfer] = await Promise.all([
        page.waitForEvent("download"),
        b("Download JSON", dialog).click(),
      ]);
      assert.match(transfer.suggestedFilename(), /claim.*\.json$/);
      const records = JSON.parse(fs.readFileSync(await transfer.path(), "utf8"));
      assert.equal(records.length, 3);
      assert.deepEqual(Object.keys(records[2]).sort(), ["email", "score", "title"]);
      assert.equal(records[2].email, "sample-3@example.invalid");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await filter.inputValue(), "email");
      await page.reload();
      await table.waitFor();
      assert.equal(await filter.inputValue(), "email");
      assert.equal(await column.getAttribute("aria-sort"), "descending");
      await download.click();
      fs.appendFileSync(file, "\n");
      await b("Download JSON", dialog).click();
      await dialog
        .getByRole("alert")
        .filter({ hasText: /[Cc]hanged|refresh/i })
        .waitFor();
      assert.ok(await count.isVisible());
      assert.equal(fs.readFileSync(file, "utf8"), saved + "\n");
      await page.keyboard.press("Escape");
      assert.deepEqual(traffic, ["inventory", "fixtures", "inventory", "fixtures"]);
      assert.deepEqual(errors, []);
    },
  );

for (const runtime of runtimes)
  test(
    runtime + " synthetic downloads keep the chosen row limit through failure, cancellation and retry",
    { timeout: 180000 },
    async (t) => {
      const { gui, revision } = await fixture(t, runtime, { large: true });
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1024, height: 740 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(18000);
      const errors = [],
        downloads = [],
        requests = [];
      page.on("pageerror", (error) => errors.push(error.name));
      page.on("download", (file) => downloads.push(file));
      page.on("request", (request) => {
        if (!request.url().endsWith("/source/privacy")) return;
        const data = request.postDataJSON();
        if (data.action === "fixtures") requests.push(data);
      });
      if (process.env.KP_PRIVACY_AXE)
        await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
      await page.goto(gui.origin + "/?view=privacy#project=" + gui.session);
      const open = page.getByRole("button", { name: "Generate test data" });
      const filter = page.getByRole("searchbox", { name: "Search fields" });
      const dialog = page.getByRole("dialog", { name: "Generate test data" });
      const count = dialog.getByRole("spinbutton", { name: "Rows" });
      const picker = dialog.getByRole("button", { name: /^Module ·/ });
      const submit = dialog.getByRole("button", { name: "Download JSON" });
      const shot = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-count-" + name + ".png"),
          });
      };
      await filter.fill("cost");
      await open.press("Enter");
      assert.equal(await count.getAttribute("max"), "10000");
      assert.equal(await count.inputValue(), "5");
      await count.fill("10000");
      await picker.press("Enter");
      await page.getByRole("option", { name: "team", exact: true }).press("Enter");
      assert.equal(await count.getAttribute("max"), "6250");
      assert.equal(await count.inputValue(), "10000");
      await submit.click();
      const warning = dialog.getByRole("alert");
      await warning.filter({ hasText: /6,250/ }).waitFor();
      assert.equal(await count.getAttribute("aria-invalid"), "true");
      assert.ok(await count.evaluate((el) => document.activeElement === el));
      await shot("invalid");
      await picker.click();
      await page.getByRole("option", { name: "claim", exact: true }).click();
      assert.equal(await count.getAttribute("aria-invalid"), null);
      assert.equal(await count.inputValue(), "10000");
      assert.match(await dialog.innerText(), /100,000/);
      for (const bad of ["", "-1", "1.5", "10001"]) {
        await count.fill(bad);
        await count.press("Enter");
        await warning.filter({ hasText: /10,000/ }).waitFor();
      }
      assert.equal(requests.length, 0);
      await count.fill("10000");
      for (const [width, scale, theme] of [
        [1440, 100, "light"],
        [768, 100, "dark"],
        [320, 200, "light"],
        [768, 100, "forced"],
      ]) {
        await page.setViewportSize({ width, height: 690 });
        await page.emulateMedia({
          colorScheme: theme === "dark" ? "dark" : "light",
          forcedColors: theme === "forced" ? "active" : "none",
        });
        await page.evaluate((scale) => (document.documentElement.style.fontSize = scale + "%"), scale);
        await equalHeights(dialog.locator("footer button"));
        assert.ok(
          await dialog.evaluate((d) =>
            [d, ...d.querySelectorAll("header,footer,.body,button,p")].every(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
          ),
          "the help and controls must fit the dialog",
        );
        await shot(width + "-" + theme);
        if (
          theme === "forced" &&
          (await page.evaluate(() => matchMedia("(forced-colors: active)").matches))
        ) {
          const dividers = await dialog.evaluate((d) => {
            return [
              ["header", "::after"],
              ["footer", "::before"],
            ].map(([tag, pseudo]) => {
              const node = d.querySelector(tag);
              const style = getComputedStyle(node, pseudo);
              return (
                style.height === "1px" &&
                Number.parseFloat(style.width) === node.clientWidth &&
                style.backgroundColor !== "rgba(0, 0, 0, 0)"
              );
            });
          });
          assert.deepEqual(dividers, [true, true], "forced colors retains full dialog dividers");
        }
        if (width === 320) {
          await submit.focus();
          await submit.scrollIntoViewIfNeeded();
          assert.ok(
            await submit.evaluate((b) => {
              const frame = b.closest("dialog").getBoundingClientRect(),
                rect = b.getBoundingClientRect();
              return frame.top <= rect.top && frame.bottom >= rect.bottom;
            }),
            "the download action stays reachable at 200% text",
          );
          await shot("320-actions");
          await count.focus();
        }
        if (process.env.KP_PRIVACY_AXE && theme !== "forced") {
          const ids = await page.evaluate(async () =>
            (
              await axe.run(".privacy-fixtures", {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              })
            ).violations.map((v) => v.id),
          );
          assert.deepEqual(ids, []);
        }
      }
      await page.emulateMedia({ forcedColors: "none" });
      // Lose the transport response after the actual read-only request finishes.
      const status = [];
      await page.route(
        "**/source/privacy",
        async (route) => {
          const response = await route.fetch();
          status.push(response.status());
          await route.abort("failed");
        },
        { times: 1 },
      );
      await count.press("Enter");
      await warning.filter({ hasText: /try again/i }).waitFor();
      assert.deepEqual(status, [200]);
      assert.equal(requests.length, 1);
      assert.equal(downloads.length, 0);
      assert.ok(await submit.isEnabled());
      assert.equal(await count.inputValue(), "10000");
      await shot("lost");
      let release, received;
      const late = new Promise((resolve) => {
        release = resolve;
      });
      const sent = new Promise((resolve) => {
        received = resolve;
      });
      await page.route(
        "**/source/privacy",
        async (route) => {
          try {
            const response = await route.fetch();
            received(response.status());
            await late;
            await route.fulfill({ response }).catch(() => {});
          } catch {
            received(-1);
          }
        },
        { times: 1 },
      );
      try {
        await submit.click();
        assert.equal(await sent, 200);
        assert.ok((await submit.isDisabled()) && (await picker.isDisabled()) && (await count.isDisabled()));
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        assert.ok(await open.evaluate((el) => el === document.activeElement));
        await open.click();
        assert.equal(await count.inputValue(), "5");
      } finally {
        release();
        await page.unrouteAll({ behavior: "wait" });
      }
      assert.equal(downloads.length, 0);
      assert.equal(requests.length, 2);
      await count.fill("10000");
      const [file] = await Promise.all([page.waitForEvent("download"), submit.click()]);
      await dialog.waitFor({ state: "detached" });
      assert.equal(file.suggestedFilename(), "claim-samples.json");
      const text = fs.readFileSync(await file.path(), "utf8");
      const bytes = Buffer.byteLength(text);
      assert.ok(bytes > 1 << 20 && bytes <= 16 << 20);
      const rows = JSON.parse(text);
      assert.equal(rows.length, 10000);
      const keys = ["billingReference", "deliveryReference", "displayLabel", "email", "score", "title"];
      assert.ok(
        rows.every(
          (r, i) =>
            Object.keys(r).sort().join() === keys.join() &&
            r.score === i + 1 &&
            r.email === "sample-" + (i + 1) + "@example.invalid" &&
            ["billingReference", "deliveryReference", "displayLabel", "title"].every(
              (k) => r[k] === "sample-" + (i + 1),
            ),
        ),
      );
      assert.equal(await filter.inputValue(), "cost");
      assert.equal(downloads.length, 1);
      assert.equal(requests.length, 3);
      assert.ok(
        requests.every(
          (r) =>
            r.module === "claim" &&
            r.count === 10000 &&
            r.revision === revision &&
            Object.keys(r).length === 4,
        ),
      );
      assert.deepEqual(errors, []);
      t.diagnostic(
        "3 explicit requests, 1 downloaded file, " + rows.length + " verified rows, " + bytes + " bytes",
      );
    },
  );
