const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

for (const go of process.env.KIMEPOP_GO ? [false, true] : [false]) {
  const runtime = go ? "Go" : "Node";
  test(
    runtime + " source review reconciles cancelled, rejected, applied and newer revisions after network loss",
    async (t) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-source-"));
      t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
      const root = path.join(tmp, "store");
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
      const run = (folder, ...args) =>
        execFileSync(cli[0], [...cli.slice(1), ...args], { cwd: folder, stdio: "pipe" });
      run(tmp, "new", "store", "--db", "sqlite");
      run(root, "m", "product", "-f", "name:string!,price:number");
      const spec = path.join(
        root,
        go ? "internal/modules/product/product.spec.json" : "src/modules/product/product.spec.js",
      );
      const original = fs.readFileSync(spec, "utf8");
      const server = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("dialog", (dialog) => dialog.accept());
      page.setDefaultTimeout(6000);
      const btn = (name) => page.getByRole("button", { name, exact: true });
      const click = (name) => btn(name).click();
      const dialog = page.locator("dialog[open]").last();
      const base = "http://127.0.0.1:" + server.address().port;
      // Preparing a review runs the generator. Keep the shorter interaction
      // timeout for the subsequent controls and the deliberately lost reply.
      const prepareReview = async () => {
        const [response] = await Promise.all([
          page.waitForResponse(r => r.url() === base + "/review" && r.request().method() === "POST", { timeout: 40000 }),
          click("Review changes"),
        ]);
        assert.equal(response.status(), 200);
        await btn("Apply changes").waitFor();
      };
      await page.goto(base + "/");
      await click("Open project");
      await click("Choose folder…");
      await btn("Review changes").waitFor();
      const url = new URL(page.url());
      url.search = "?view=endpoints&module=product";
      await page.goto(url.toString());
      const session = new URLSearchParams(url.hash.slice(1)).get("project");
      const pending = () => page.evaluate((k) => sessionStorage.getItem(k), "kimepop.source." + session);
      const confirmPath = async (path) => {
        await click("Edit endpoints");
        assert.equal(await page.getByLabel("Base path").inputValue(), path);
        await click("Cancel");
      };
      const capture = async (name, width, theme) => {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
        await page.setViewportSize({ width, height: 820 });
        await page.evaluate(
          (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"),
          width,
        );
        assert.ok(await dialog.evaluate((d) => d.clientWidth + 1 >= d.scrollWidth));
        if (process.env.KP_DOMAIN_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_DOMAIN_EVIDENCE, "source-" + name + "-" + width + ".png"),
          });
      };
      const post = (route, id) =>
        page.request.post(base + route, {
          data: { id },
          headers: { Origin: base, "X-Kimepop-Session": session },
        });
      const editPath = async (name) => {
        await click("Edit endpoints");
        await page.getByLabel("Base path").fill(name);
        await click("Review endpoints");
        await click("Apply endpoints");
      };
      const calls = [];
      let drop = "not-sent",
        lastStatus,
        received,
        finish;
      const written = new Promise((resolve) => (received = resolve));
      const held = new Promise((resolve) => (finish = resolve));
      t.after(() => finish());
      await page.route("**/apply", async (route) => {
        const { id } = route.request().postDataJSON();
        calls.push(id);
        if (drop === "not-sent") return route.abort("failed");
        const result = await route.fetch();
        lastStatus = result.status();
        if (drop === "hold") {
          received();
          await held;
        }
        return route.abort("failed").catch(() => {});
      });
      await editPath("catalog-v2");
      await prepareReview();
      await page.evaluate(() => {
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith("kimepop.source.")) {
            Storage.prototype.setItem = setItem;
            throw Error("Storage disabled");
          }
          return setItem.call(this, key, value);
        };
      });
      await click("Apply changes");
      await dialog.getByText(/Enable session storage/).waitFor();
      assert.equal(calls.length, 0);
      await click("Keep editing");
      await confirmPath("catalog-v2");
      await prepareReview();
      await click("Apply changes");
      await btn("Check status").waitFor();
      assert.equal(await pending(), calls[0]);
      await click("Check status");
      await btn("Cancel pending apply").waitFor();
      await capture("pending", 768, "dark");
      await click("Cancel pending apply");
      await dialog.getByText(/did not run/).waitFor();
      assert.equal(await pending(), null);
      // Late delivery after cancellation must be unable to consume a review.
      assert.equal((await post("/apply", calls[0])).status(), 422);
      assert.equal(fs.readFileSync(spec, "utf8"), original);
      await click("Close");
      await confirmPath("catalog-v2");
      await prepareReview();
      const other = path.join(root, "local-note.txt");
      fs.writeFileSync(other, "newer edit\n");
      drop = "reject";
      await click("Apply changes");
      await page.getByText(/Outcome unknown/).waitFor();
      assert.equal(lastStatus, 422);
      await page.route("**/apply/status", (r) => r.abort("failed"), { times: 1 });
      await page.route("**/project", (r) => r.abort("failed"), { times: 1 });
      await page.reload();
      await page.getByText(/Project unavailable/).waitFor();
      assert.equal(await pending(), calls[1]);
      await click("Check status");
      await dialog.getByText(/Outcome unknown/).waitFor();
      await btn("Check status").waitFor();
      assert.equal(await pending(), calls[1]);
      await capture("unavailable", 320, "dark");
      await click("Check status");
      await dialog.getByText(/changed since review/).waitFor();
      assert.equal(await pending(), null);
      await capture("rejected", 1440, "light");
      await click("Reopen project");
      assert.match(await dialog.innerText(), /1 module[\s\S]*product/);
      await page.keyboard.press("Escape");
      await click("Close");
      await confirmPath("catalog-v2");
      assert.match(await page.locator(".draft-state").innerText(), /Unapplied/);
      await click("Review changes");
      await dialog.getByText(/changed/i).waitFor();
      assert.equal(await btn("Apply changes").count(), 0);
      assert.equal(calls.length, 2);
      await click("Close");
      assert.equal(fs.readFileSync(other, "utf8"), "newer edit\n");
      fs.unlinkSync(other);
      drop = "saved";
      await prepareReview();
      await click("Apply changes");
      await btn("Check status").waitFor();
      assert.equal(lastStatus, 200);
      const id = calls[2];
      assert.equal(await pending(), id);
      assert.match(fs.readFileSync(spec, "utf8"), /catalog-v2/);
      assert.equal(
        fs.readFileSync(path.join(root, ".kimepop/.gui-backups", id, path.relative(root, spec)), "utf8"),
        original,
      );
      await page.keyboard.press("Escape");
      await btn("Check source status").waitFor();
      await confirmPath("catalog-v2");
      await click("Fields");
      await btn("Check source status").waitFor();
      await page.goBack();
      await confirmPath("catalog-v2");
      fs.writeFileSync(other, "a later change\n");
      let release;
      const blocked = new Promise((resolve) => (release = resolve));
      await page.route(
        "**/apply/status",
        async (r) => {
          await blocked;
          await r.abort("failed").catch(() => {});
        },
        { times: 1 },
      );
      await click("Check source status");
      await dialog.getByText(/Checking the saved revision/).waitFor();
      const reloading = page.reload();
      await reloading;
      release();
      await dialog.getByText(/newer changes/i).waitFor();
      assert.equal(await pending(), null);
      assert.equal(calls.length, 3);
      await click("Done");
      await confirmPath("catalog-v2");
      assert.equal(fs.readFileSync(other, "utf8"), "a later change\n");
      assert.deepEqual(
        fs.readdirSync(path.join(root, ".kimepop/.gui-backups")).filter((n) => !n.startsWith(".")),
        [id],
      );
      assert.equal((await (await post("/apply", id)).json()).state, "newer");
      assert.equal((await (await post("/apply/cancel", id)).json()).state, "newer");
      await editPath("catalog-v3");
      await prepareReview();
      await click("Apply changes");
      await btn("Check status").waitFor();
      await page.keyboard.press("Escape");
      await editPath("catalog-v4");
      await click("Check source status");
      await dialog.getByText(/later browser edits/).waitFor();
      await click("Reopen project");
      await dialog.getByRole("button", { name: "Keep editing" }).click();
      await click("Done");
      await confirmPath("catalog-v4");
      await click("Review changes");
      await dialog.getByText(/changed on disk/).waitFor();
      await click("Reopen project");
      const saved = page.waitForEvent("download");
      await dialog.getByRole("button", { name: "Save draft" }).click();
      const draft = JSON.parse(fs.readFileSync(await (await saved).path(), "utf8"));
      assert.equal(draft.modules[0].behavior.basePath, "catalog-v4");
      await click("Discard and reopen");
      await confirmPath("catalog-v3");
      drop = "hold";
      await editPath("catalog-v5");
      await prepareReview();
      await capture("review", 320, "light");
      const actions = await dialog
        .locator("footer button")
        .evaluateAll((list) => list.map((button) => button.offsetHeight));
      assert.equal(actions.length, 2);
      assert.equal(actions[0], actions[1], "Reflowed decision controls retain equal height");
      assert.ok(
        await btn("Apply changes").evaluate((b) => b.getBoundingClientRect().bottom <= innerHeight),
        "Apply stays visible at 320px",
      );
      await dialog.locator(".files").press("End");
      await page.waitForFunction(() => {
        const files = document.querySelector("dialog .files");
        return Math.abs(files.scrollTop + files.clientHeight - files.scrollHeight) < 2;
      });
      await click("Apply changes");
      await written;
      await dialog.getByText(/Applying source changes/).waitFor();
      await page.reload();
      finish();
      await dialog.getByText(/Backups of changed/).waitFor();
      await click("Done");
      await confirmPath("catalog-v5");
      assert.equal(await pending(), null);
      assert.equal(calls.length, 5);
      const backups = fs
        .readdirSync(path.join(root, ".kimepop/.gui-backups"))
        .filter((n) => !n.startsWith("."));
      assert.deepEqual(backups.sort(), calls.slice(2).sort());
      assert.deepEqual(errors, []);
    },
  );
}
