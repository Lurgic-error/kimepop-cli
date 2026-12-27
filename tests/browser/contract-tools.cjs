const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { chooseLocalJSON } = require("../fixtures/local-file-picker.cjs");
const { go, fixture } = require("../fixtures/client-export.cjs");
const { api, events, reference, text, encode } = require("../fixtures/contract-tools.cjs");
for (const runtime of ["go", "node"])
  test(
    runtime +
      " service contract tools review local files, compare and download only the intended typed artifacts",
    {
      skip: !go,
      timeout: 240000,
    },
    async (t) => {
      const axe = process.env.KP_AXE;
      const f = fixture(t, false, runtime),
        { verify, merge } = reference(f);
      const gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => f.root });
      f.cleanup.push(() => gui.close());
      const browser = await browserType.launch({ env: f.env });
      f.cleanup.push(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(20000);
      if (axe) await page.addInitScript({ path: axe });
      const home = "http://127.0.0.1:" + gui.address().port;
      const eventsOut = [],
        downloads = [],
        errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("request", (req) => {
        const url = new URL(req.url());
        if (url.origin !== home) errors.push("unexpected origin");
        if (url.pathname !== "/admin") return;
        const { action, kind, documents, revision, archiveScope, ...extra } = req.postDataJSON();
        if (action !== "contractTools") return;
        if (!archiveScope || !revision || Object.keys(extra).length) errors.push("unexpected envelope");
        eventsOut.push({ kind, documents });
      });
      page.on("download", (d) => downloads.push(d.suggestedFilename()));
      const b = (name, owner = page) => owner.getByRole("button", { name, exact: true }).first();
      const trigger = runtime === "go" ? "Export client" : "Export docs";
      const parent = page.getByRole("dialog", { name: trigger, exact: true });
      const drawer = page.getByRole("dialog", { name: "Go contract tools", exact: true });
      const launch = b("Go contract tools", parent);
      const control = (name) => b(name, drawer);
      const shot = async (name) => {
        if (f.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(f.env.KP_EVIDENCE, runtime + "-" + browserType.name() + "-" + name + ".png"),
          });
      };
      await page.goto(home);
      await page.locator("#startup").waitFor({ state: "hidden", timeout: 30000 });
      await b("Open project").click();
      await b("Choose folder…").click();
      await b("Review changes").waitFor();
      await page.goto(home + "/?view=docs" + new URL(page.url()).hash);
      await page.getByLabel("Search Generated routes").fill("tickets");
      await b(trigger).press("Enter");
      await parent.waitFor();
      if (runtime === "go") assert.equal(await b("SDK", parent).getAttribute("aria-pressed"), "true");
      if (!(await launch.count())) await shot("before");
      assert.equal(await launch.count(), 1, "Standalone export offers typed contracts");
      const open = async () => {
        await launch.press("Enter");
        await drawer.waitFor();
      };
      const close = async () => {
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "detached" });
        assert.ok(await launch.evaluate((el) => el === document.activeElement));
        if (runtime === "go") assert.equal(await b("SDK", parent).getAttribute("aria-pressed"), "true");
      };
      await open();
      assert.match(await drawer.innerText(), /256 KiB/);
      assert.ok(await control("Prepare ZIP").isDisabled());
      const put = async (i, doc, name) => {
        const trigger = drawer.getByRole("button", { name: /^(Choose|Replace) file for / }).nth(i);
        const input = drawer.getByLabel(i ? "Choose second file" : "Choose first file", { exact: true });
        await chooseLocalJSON(t, page, trigger, input, name, text(doc));
        await drawer.getByText(name, { exact: true }).waitFor();
      };
      const left = api("stocks"),
        right = api("orders");
      const long = "public-synthetic-typed-contract-" + "test".repeat(10) + ".json";
      await put(0, { ...left, example: "SENSITIVE" }, "invalid.json");
      await drawer
        .getByRole("alert")
        .filter({ hasText: /example|structural/i })
        .waitFor();
      assert.equal(eventsOut.length, 0);
      assert.ok(await control("Prepare ZIP").isDisabled());
      await control("Remove first file").click();
      await put(0, left, long);
      assert.equal(eventsOut.length, 0, "File selection must stay in the browser until a command is chosen");
      const save = async (name, kind) => {
        const task = page.waitForEvent("download");
        await control(name).click();
        const download = await task;
        verify(fs.readFileSync(await download.path()), kind);
      };
      await control("Prepare ZIP").press("Enter");
      await control("Download ZIP").waitFor();
      assert.deepEqual(eventsOut.at(-1), { kind: "generate", documents: [encode(left)] });
      await shot("prepared");
      await close();
      await open();
      await save("Download ZIP", "left");
      await control("Compare").click();
      await put(0, left, "old.json");
      await put(1, merge, "candidate.json");
      await control("Check compatibility").press("Enter");
      await drawer.getByText("Compatible paths", { exact: true }).waitFor();
      await put(1, right, "changed.json");
      assert.equal(await drawer.getByText("Compatible paths", { exact: true }).count(), 0);
      await control("Check compatibility").click();
      await drawer.getByText("Incompatible paths", { exact: true }).waitFor();
      await shot("diff");
      await control("Compare").press("ArrowRight");
      assert.equal(await control("Merge").getAttribute("aria-pressed"), "true");
      await put(0, left, long);
      await put(1, right, "orders.json");
      for (const width of [1440, 960, 768, 680, 320]) {
        await page.setViewportSize({ width, height: width === 320 ? 700 : 940 });
        await page.emulateMedia({
          colorScheme: width === 1440 ? "light" : "dark",
          forcedColors: width === 680 ? "active" : "none",
        });
        await page.evaluate(
          (width) => (document.documentElement.style.fontSize = width === 320 ? "200%" : ""),
          width,
        );
        const fits = await drawer.evaluate((d) => {
          const visible = [
            d,
            ...d.querySelectorAll(".body,button,.views,.api-version,.api-selected,footer"),
          ].filter((n) => n.offsetWidth);
          const groups = [...d.querySelectorAll(".views,footer")];
          return (
            visible.every((n) => n.scrollWidth <= n.clientWidth + 1) &&
            groups.every((g) => {
              const items = [...g.querySelectorAll("button")].filter((b) => b.offsetWidth);
              return items.every(
                (b) =>
                  b.offsetHeight === items[0].offsetHeight &&
                  getComputedStyle(b).height === getComputedStyle(items[0]).height,
              );
            })
          );
        });
        assert.ok(fits, "Matched controls at " + width);
        if (axe && [1440, 320].includes(width)) {
          const issues = await drawer.evaluate(async (el) =>
            (
              await window.axe.run(el, {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              })
            ).violations.map((v) => v.id),
          );
          assert.deepEqual(issues, []);
        }
        await control("Prepare JSON").scrollIntoViewIfNeeded();
        await shot(String(width));
      }
      await control("Prepare JSON").click();
      await save("Download JSON", "merge");
      await page.setViewportSize({ width: 1024, height: 900 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await control("Generate").click();
      await put(0, events, "events.json");
      await control("Prepare ZIP").click();
      await save("Download ZIP", "events");
      // Hold the real response after private generation. Hide must preserve the
      // attempt while cancellation makes this late result unpublishable.
      let held, release;
      const captured = new Promise((done, fail) => {
          const timeout = setTimeout(
            () => fail(new Error("No contract result to hold for cancellation")),
            45000,
          );
          timeout.unref();
          held = () => {
            clearTimeout(timeout);
            done();
          };
        }),
        delayed = new Promise((done) => (release = done));
      await page.route("**/admin", async (route) => {
        if (route.request().postDataJSON().action !== "contractTools") return route.continue();
        const response = await route.fetch();
        held();
        await delayed;
        await route.fulfill({ response }).catch(() => {});
      });
      await put(0, left, "selected.json");
      await control("Prepare ZIP").click();
      await captured;
      await close();
      await open();
      await control("Cancel preparation").click();
      release();
      await page.unrouteAll({ behavior: "wait" });
      await drawer
        .getByText(/Canceled/)
        .first()
        .waitFor();
      assert.equal(await control("Download ZIP").count(), 0);
      await put(0, left, "discard.json");
      await control("Prepare ZIP").press("Enter");
      await control("Download ZIP").waitFor();
      await control("Discard").press("Enter");
      await drawer.getByText("Files discarded.", { exact: true }).waitFor();
      assert.equal(await control("Download ZIP").count(), 0);
      assert.equal(await drawer.getByText("discard.json", { exact: true }).count(), 0);
      assert.ok(await control("Prepare ZIP").isDisabled());
      await put(0, left, "last.json");
      await control("Prepare ZIP").click();
      await control("Download ZIP").waitFor();
      fs.appendFileSync(f.file, "\n");
      await control("Download ZIP").click();
      await drawer
        .getByRole("alert")
        .filter({ hasText: /changed|reopen|refresh/i })
        .waitFor();
      assert.equal(await control("Download ZIP").count(), 0);
      await shot("changed");
      const state = await page.evaluate(() =>
        JSON.stringify([location.href, history.state, localStorage, sessionStorage]),
      );
      assert.ok(!state.includes(long) && !state.includes(encode(left)) && !state.includes("SENSITIVE"));
      assert.deepEqual(downloads, ["go-contract.zip", "merged-contract.json", "go-contract.zip"]);
      assert.deepEqual(errors, []);
      await close();
      await page.keyboard.press("Escape");
      await parent.waitFor({ state: "detached" });
      assert.equal(await page.getByLabel("Search Generated routes").inputValue(), "tickets");
      t.diagnostic("Two five-file ZIPs and one merged JSON matched the trusted CLI");
    },
  );
