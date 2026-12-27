// Disposable, offline source history and a fail-if-called sentinel. There is no
// deployment in this test. The operator lock stays disabled throughout.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");
const { generateKeyPairSync, sign, createHash } = require("node:crypto");
const { chromium } = require("playwright");
for (const runtime of ["node", "go"])
  test(
    runtime + " prepares a verifiable operator request without signing it or running the release",
    { timeout: 930000 },
    async (t) => {
      const previous = { ...process.env };
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-request-"))),
        root = path.join(dir, "demo");
      t.after(() => {
        process.env = previous;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const go = runtime === "go";
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
      const command = (cwd, ...args) =>
        execFileSync(args[0], args.slice(1), { cwd, stdio: "pipe" }).toString().trim();
      command(dir, ...cli, "new", "demo", "--db", "sqlite");
      command(root, ...cli, "m", "ticket", "-f", "name:string!");
      if (!go)
        command(root, "npm", "install", "--offline", "--package-lock-only", "--no-audit", "--ignore-scripts");
      const git = (...args) => command(root, "git", "-c", "core.hooksPath=/dev/null", ...args);
      git("init", "-q");
      git("add", ".");
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=release@example.invalid",
        "commit",
        "-qm",
        "Synthetic request fixture",
      );
      const commit = git("rev-parse", "HEAD");
      const runner = path.join(dir, "runner"),
        sentinel = path.join(dir, "never-run");
      fs.writeFileSync(runner, '#!/bin/sh\n: > "' + sentinel + '"\nexit 1\n', { mode: 0o700 });
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      delete process.env.KIMEPOP_GUI_RELEASES;
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(dir, "private"),
        KIMEPOP_RELEASE_RUNNER: runner,
        KIMEPOP_RELEASE_KEY: publicKey
          .export({ type: "spki", format: "der" })
          .subarray(-32)
          .toString("base64"),
        KIMEPOP_RELEASE_SIGNING_SEED: privateKey
          .export({ type: "pkcs8", format: "der" })
          .subarray(-32)
          .toString("base64"),
      });
      const server = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(25000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const btn = (name) => page.getByRole("button", { name, exact: true }).first(),
        click = (name) => btn(name).click();
      const confirm = (name) =>
        page.locator("dialog[open]").last().getByRole("button", { name, exact: true }).click();
      const base = "http://127.0.0.1:" + server.address().port;
      await page.goto(base + "/");
      await click("Open project");
      await click("Choose folder…");
      await btn("Review changes").waitFor();
      const hash = new URL(page.url()).hash;
      await page.goto(base + "/?view=releases" + hash);
      await click("Build release");
      await page.getByLabel("Version", { exact: true }).fill("v2.1.0");
      await confirm("Build release");
      await Promise.race([
        btn("Review deployment").waitFor({ timeout: 900000 }),
        page
          .getByText(/Build release · Failed/)
          .waitFor({ timeout: 900000 })
          .then(() => {
            throw Error("Signed fixture build failed");
          }),
      ]);
      delete process.env.KIMEPOP_RELEASE_SIGNING_SEED;
      await btn("Prepare request").waitFor({ timeout: 6000 });
      const call = async (action, payload = {}) =>
        page.evaluate(
          async ({ action, payload }) => {
            const post = async (route, data) =>
              fetch(route, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "X-Kimepop-Session": location.hash.split("=")[1],
                },
                body: JSON.stringify(data),
              });
            const { revision } = await (await post("/project", {})).json();
            const response = await post("/operations", { action, ...payload, revision });
            return response.ok ? response.json() : { error: response.status };
          },
          { action, payload },
        );
      const release = (await call("status")).releases[0];
      const valid = { release: release.id, direction: "deploy", environment: "local" };
      for (const invalid of [{ direction: "delete" }, { environment: "../test" }, { release: "foreign-id" }])
        assert.equal((await call("prepareApproval", { ...valid, ...invalid })).error, 422);
      const ids = [];
      let downloads = 0;
      page.on("download", () => downloads++);
      for (const direction of ["deploy", "rollback"]) {
        await click("Prepare request");
        const env = page.getByLabel("Environment", { exact: true });
        const action = page.getByRole("button", { name: /Action.*Deploy/i });
        if (direction === "deploy") {
          await action.press("Enter");
          await page.getByRole("option", { name: "Roll back", exact: true }).waitFor();
          await page.keyboard.press("End");
          await page.keyboard.press("Escape");
          assert.ok(await action.evaluate((e) => e === document.activeElement));
        } else {
          await action.click();
          await page.getByRole("option", { name: "Roll back", exact: true }).click();
        }
        await env.fill("qa-local");
        await confirm("Review request");
        await btn("Download request").waitFor({ timeout: 300000 });
        if (direction === "deploy") {
          await page.keyboard.press("Escape");
          await btn("Download request").waitFor({ state: "hidden" });
          assert.equal(downloads, 0);
          assert.equal(await env.inputValue(), "qa-local");
          assert.ok(await action.isVisible());
          await confirm("Review request");
          await btn("Download request").waitFor({ timeout: 300000 });
        }
        const dialog = page.locator("dialog[open]").last();
        assert.match(await dialog.innerText(), /unsigned/i);
        assert.match(await dialog.innerText(), new RegExp(commit));
        if (direction === "rollback") {
          await page.setViewportSize({ width: 320, height: 420 });
          await page.emulateMedia({ colorScheme: "dark" });
          await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
          await btn("Download request").scrollIntoViewIfNeeded();
        }
        assert.ok(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "ops-request-" + runtime + "-" + direction + ".png"),
          });
        const pending = page.waitForEvent("download");
        await click("Download request");
        const download = await pending;
        assert.match(download.suggestedFilename(), /unsigned.+\.json$/);
        const raw = fs.readFileSync(await download.path()),
          request = JSON.parse(raw);
        assert.deepEqual(Object.keys(request).sort(), [
          "action",
          "artifact",
          "commit",
          "environment",
          "expires",
          "id",
          "project",
          "runner",
        ]);
        assert.ok(
          Date.parse(request.expires) > Date.now() && Date.parse(request.expires) <= Date.now() + 1800000,
        );
        assert.equal(request.action, direction);
        assert.equal(request.artifact, release.sha256);
        assert.equal(request.commit, commit);
        assert.equal(request.project, "demo");
        assert.equal(request.environment, "qa-local");
        assert.equal(request.runner, createHash("sha256").update(fs.readFileSync(runner)).digest("hex"));
        require("../../scripts/acceptance/control-receipt.cjs").confirm("approval-request");
        ids.push(request.id);
        const envelope = {
          approval: raw.toString("base64"),
          signature: sign(
            null,
            Buffer.concat([Buffer.from("kimepop-release-v1\0"), raw]),
            privateKey,
          ).toString("base64"),
        };
        const preview = await call("planRelease", { release: release.id, direction, packet: envelope });
        assert.equal(preview.approval, request.id);
        assert.equal(
          (await call("planRelease", { release: release.id, direction, packet: request })).error,
          422,
        );
        assert.ok(!fs.existsSync(sentinel));
      }
      assert.notEqual(ids[0], ids[1]);
      if (!go) {
        const gate = (await call("status")).runs.find((run) => run.kind === "release");
        // The generated ticket suite now has executable route tests.
        assert.ok(gate.counts.passed > 0);
        assert.equal(gate.counts.failed, 0);
        assert.equal(gate.counts.todo, 0);
        assert.equal(gate.counts.skipped, 0);
        await page.setViewportSize({ width: 1440, height: 940 });
        await page.goto(base + "/?view=tests" + hash);
        await page.getByText("Tests from release build", { exact: true }).waitFor({ timeout: 5000 });
        await click("View details");
        const table = page.getByRole("table", { name: "Test suites" });
        await table.waitFor();
        assert.match(await table.innerText(), /routes\.test\.js/);
        await page.keyboard.press("Escape");
      }
      fs.appendFileSync(path.join(root, go ? "kimepop.json" : "package.json"), "\n");
      assert.equal((await call("prepareApproval", valid)).error, 422);
      assert.equal((await call("status")).runs.filter((r) => r.kind === "execute").length, 0);
      assert.ok(!fs.existsSync(sentinel));
      assert.deepEqual(errors, []);
    },
  );
