const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { go, fixture } = require("../fixtures/client-export.cjs");

test(
  "API documentation exports a Go client and contract test kit for fresh and reopened services",
  {
    skip: !go,
    timeout: 290000,
  },
  async (t) => {
    const live = process.env.KP_OPERATIONS_LIVE === "1";
    const f = fixture(t);
    if (live) {
      f.run(f.root, "migrate", "create", "initial");
      f.run(f.root, "migrate", "apply");
    }
    f.oracle();
    const gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => f.root });
    f.cleanup.push(() => gui.close());
    const browser = await browserType.launch({ env: f.env });
    f.cleanup.push(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const base = "http://127.0.0.1:" + gui.address().port;
    const button = (name, owner = page) => owner.getByRole("button", { name, exact: true }).first();
    const launch = button("Export client");
    const view = async (name) => {
      await page.goto(base + "/?view=" + name + new URL(page.url()).hash);
      await page.locator("#startup").waitFor({ state: "hidden", timeout: 30000 });
    };
    const dialog = page.getByRole("dialog", { name: "Export client", exact: true });
    const control = (name) => button(name, dialog);
    const filter = page.getByLabel("Search Generated routes", { exact: true });
    const capture = async (suffix) => {
      if (f.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(f.env.KP_EVIDENCE, "go-client-" + browserType.name() + "-" + suffix + ".png"),
        });
    };
    const faults = [],
      downloads = [];
    page.setDefaultTimeout(25000);
    page.on("pageerror", (e) => faults.push(e.name));
    page.on("download", (d) => downloads.push(d.suggestedFilename()));
    page.on("request", (req) => {
      if (new URL(req.url()).origin !== base) faults.push("unexpected destination");
    });
    await page.goto(base);
    await page.locator("#startup").waitFor({ state: "hidden", timeout: 30000 });
    assert.equal(
      await page.evaluate(
        async () =>
          (
            await fetch("/admin", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "exportClient", kind: "sdk" }),
            })
          ).status,
      ),
      403,
    );
    await button("Open project").click();
    await button("Choose folder…").click();
    await button("Review changes").waitFor();
    const firstSession = new URL(page.url()).hash;
    if (live) {
      await view("server");
      await button("Start server").click();
      await button("Start server", page.locator("dialog[open]")).click();
      await page.getByRole("link", { name: "Swagger UI" }).first().waitFor({ timeout: 105000 });
    }
    await view("docs");
    await filter.fill("tickets");
    if (!(await launch.count())) await capture("before");
    assert.equal(await launch.count(), 1, "One client export entry belongs in Generated routes");
    const header = launch.locator("xpath=ancestor::header[1]");
    assert.equal(await button("Compare OpenAPI", header).count(), 1);
    assert.equal(await button("API testing", header).count(), 1);
    const layout = async (width, colors, zoom = false) => {
      await page.setViewportSize({ width, height: width === 320 ? 680 : 900 });
      await page.emulateMedia({ colorScheme: colors, forcedColors: width === 680 ? "active" : "none" });
      await page.evaluate(
        (value) => {
          document.documentElement.style.fontSize = value;
        },
        zoom ? "200%" : "",
      );
      const geometry = await header.evaluate((el) => {
        const group = el.querySelector(".adm-actions");
        const actions = [...group.querySelectorAll("button, a")];
        const bounds = group.getBoundingClientRect();
        const title = el.querySelector("h2").getBoundingClientRect();
        const frame = el.getBoundingClientRect();
        const row = actions.map((item) => item.getBoundingClientRect());
        return {
          count: actions.length,
          aligned:
            bounds.y >= title.bottom ||
            Math.abs(bounds.y + bounds.height / 2 - (title.y + title.height / 2)) <= 1,
          fits:
            bounds.left >= frame.left &&
            bounds.right <= frame.right &&
            actions.every(
              (item) =>
                item.scrollWidth <= item.clientWidth + 1 && item.scrollHeight <= item.clientHeight + 1,
            ),
          heights: [...new Set(row.map((item) => item.height))],
          rows: new Set(row.map((item) => item.y)).size,
        };
      });
      assert.equal(geometry.count, live ? 4 : 3);
      assert.ok(geometry.aligned && geometry.fits, JSON.stringify({ width, geometry }));
      assert.equal(geometry.heights.length, 1, JSON.stringify({ width, geometry }));
      t.diagnostic(
        width +
          "px " +
          colors +
          (zoom ? " 200% text" : "") +
          " · " +
          geometry.count +
          " controls, " +
          geometry.rows +
          " rows, " +
          geometry.heights[0] +
          "px each",
      );
    };
    const open = async () => {
      await launch.press("Enter");
      await dialog.waitFor();
    };
    const close = async () => {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await filter.inputValue(), "tickets");
      assert.ok(await launch.evaluate((e) => e === document.activeElement));
    };
    const fits = async () => {
      const checks = await dialog.evaluate((el) => {
        const visible = [...el.querySelectorAll(".views button")].filter((b) => b.offsetWidth);
        const segments = visible.map((e) =>
          e.getBoundingClientRect(),
        );
        const actions = Array.from(el.querySelectorAll("footer button")).filter((e) => e.offsetWidth > 0);
        return {
          fits:
            el.scrollWidth <= el.clientWidth + 1 &&
            [...actions, ...el.querySelectorAll(".views button")].every(
              (e) => e.clientWidth + 1 >= e.scrollWidth && e.clientHeight + 1 >= e.scrollHeight,
            ),
          joined: innerWidth <= 480
            ? visible.length === 1 && visible[0].getAttribute("aria-haspopup") === "listbox"
            : segments.length === 2 && Math.abs(segments[0].right - segments[1].left) <= 1 &&
            Math.abs(segments[0].width - segments[1].width) <= 1 &&
            segments[0].height === segments[1].height,
          heights: [...new Set(actions.map((e) => e.offsetHeight))],
        };
      });
      assert.ok(checks.fits && checks.joined && checks.heights.length === 1, JSON.stringify(checks));
    };
    async function download(kind) {
      const waiting = page.waitForEvent("download");
      await control("Download ZIP").click();
      const result = await waiting;
      assert.equal(result.suggestedFilename(), "supply-" + kind + ".zip");
      assert.equal(await result.failure(), null);
      const zipped = fs.readFileSync(await result.path());
      const files = f.verify(zipped, kind);
      assert.ok((await dialog.innerText()).includes(files + " files"));
      assert.ok((await dialog.innerText()).includes(result.suggestedFilename()));
      t.diagnostic(kind + " · downloaded " + files + " CLI-identical files, " + zipped.length + " bytes");
    }
    for (const width of [1440, 1140, 960, 768, 680, 320]) {
      await layout(width, width < 900 ? "dark" : "light", width === 320);
      if ([1440, 768, 680, 320].includes(width)) {
        await header.scrollIntoViewIfNeeded();
        await capture("header-" + width);
      }
      if (width === 680) {
        await open();
        await capture("forced");
        await close();
      }
    }
    await open();
    await control("Export type · SDK").waitFor();
    await fits();
    await capture("narrow-menu");
    await page.keyboard.press("Enter");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await control("Export type · Test kit").waitFor();
    assert.match(await dialog.innerText(), /Postman/);
    assert.match(await dialog.innerText(), /all saved modules/i);
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await control("Prepare ZIP").scrollIntoViewIfNeeded();
    await capture("narrow");
    await close();
    await layout(1440, "light");
    await open();
    await control("Test kit").press("ArrowLeft");
    assert.equal(await control("SDK").getAttribute("aria-pressed"),"true");
    await capture("options");

    // Only the pause and the failed request are simulated. Both downloads are
    // generated through the real project host with a real Go CLI.
    let intercepted;
    const hold = async (route) => {
      if (route.request().postDataJSON().action !== "exportClient") return route.continue();
      intercepted = route;
    };
    await page.route("**/admin", hold);
    const prepare = async () => {
      intercepted = null;
      await Promise.all([
        page.waitForRequest((r) => r.url() === base + "/admin" && r.postDataJSON().action === "exportClient"),
        control("Prepare ZIP").click(),
      ]);
      for (let i = 0; !intercepted && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(intercepted, "The private export request must be available for timing control");
      const body = intercepted.request().postDataJSON();
      assert.deepEqual(Object.keys(body).sort(), ["action", "archiveScope", "kind", "revision"]);
      assert.equal(body.kind, "sdk");
    };
    await prepare();
    await control("Cancel export").click();
    await intercepted.abort().catch(() => {});
    await control("Prepare ZIP").waitFor();
    assert.deepEqual(downloads, []);
    await prepare();
    await intercepted.fulfill({ status: 422, body: "Refresh API documentation for this project." });
    await dialog
      .getByRole("alert")
      .filter({ hasText: /Refresh API/ })
      .waitFor();
    assert.equal(await control("SDK").getAttribute("aria-pressed"), "true");
    await prepare();
    await close();
    await page
      .getByRole("status")
      .filter({ hasText: /Preparing ZIP/ })
      .waitFor();
    await filter.fill("stores");
    await open();
    await control("Cancel export").waitFor();
    await intercepted.continue();
    await page.unroute("**/admin", hold);
    await control("Download ZIP").waitFor();
    assert.deepEqual(downloads, []);
    await fits();
    await capture("ready");
    await page.setViewportSize({ width: 320, height: 680 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await control("Download ZIP").scrollIntoViewIfNeeded();
    await fits();
    assert.ok(await control("Export type · SDK").isDisabled());
    await capture("narrow-ready");
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.setViewportSize({ width: 1440, height: 900 });
    await download("sdk");
    await control("Discard ZIP").click();
    assert.equal(await control("Download ZIP").count(), 0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await filter.inputValue(), "stores");
    if (live) {
      await view("server");
      await button("Stop server").click();
      await button("Stop server", page.locator("dialog[open]")).click();
      await button("Start server").waitFor();
    }
    f.existing();
    // Reopen through the operator's picker. A same-fragment navigation may
    // preserve the old source version instead of opening the changed folder.
    await page.goto(base);
    await button("Open project").click();
    await button("Choose folder…").click();
    await button("Review changes").waitFor();
    assert.ok(new URL(page.url()).hash !== firstSession, "Reopening creates a distinct trusted session");
    await view("docs");
    await filter.fill("tickets");
    await open();
    await control("Test kit").click();
    await control("Prepare ZIP").click();
    await control("Download ZIP").waitFor();
    await page.emulateMedia({ colorScheme: "dark" });
    await capture("testkit");
    await download("testkit");
    fs.appendFileSync(f.file, "\n");
    await control("Download ZIP").click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: /project changed|saved version changed/i })
      .waitFor({ timeout: 10000 });
    assert.equal(await control("Download ZIP").count(), 0);
    await capture("stale");
    await close();
    assert.deepEqual(downloads, ["supply-sdk.zip", "supply-testkit.zip"]);
    assert.ok(!fs.existsSync(path.join(f.root, "testing/postman.json")));
    assert.match(fs.readFileSync(path.join(f.root, "testing/k6.js"), "utf8"), /local-file-do-not-export/);
    assert.deepEqual(faults, []);
  },
);
