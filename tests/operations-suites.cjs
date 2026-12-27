// Fixture code intentionally emits synthetic canaries. Only the saved and
// displayed public summaries are inspected. Child output must remain private.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID, createHash } = require("node:crypto");
const { chromium } = require("playwright");
for (const go of [false, true])
  test(
    (go ? "Go" : "Jest") +
      " dashboard persists failing and passing suite totals without test titles or diagnostics",
    { timeout: 230000 },
    async (t) => {
      const old = { ...process.env };
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-suite-")));
      t.after(() => {
        process.env = old;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const root = path.join(dir, "demo");
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(dir, "state"),
        NODE_ENV: "test",
        APP_ENV: "development",
        AUTH_MODE: "dev",
        DATABASE_URL: path.join(dir, "test.db"),
        DB_DRIVER: "sqlite",
        LOG_LEVEL: "silent",
      });
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(dir, "new", "demo", "--db", "sqlite");
      run(root, "m", "product", "-f", "name:string!");
      const secret = "Hidden" + randomUUID().replaceAll("-", "");
      const file = go ? path.join(root, secret, "suite_test.go") : path.join(root, "src", "safety.test.js");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (!go) fs.writeFileSync(path.join(root, "src", secret + ".test.js"), 'test("' + secret + '",()=>{})');
      const author = (fail) =>
        fs.writeFileSync(
          file,
          go
            ? 'package example\nimport "testing"\nfunc Test' +
                secret +
                "(t *testing.T) {if " +
                fail +
                ' {t.Fatal("' +
                secret +
                '")}}\nfunc TestLater(t *testing.T) {t.Skip("TODO: ' +
                secret +
                '")}\nfunc TestIgnore(t *testing.T) {t.Log("TODO");t.Skip("not enabled")}\nfunc TestAvailable(t *testing.T) {}\n'
            : 'test("' +
                secret +
                '",()=>{if (' +
                fail +
                ') throw Error("' +
                secret +
                '")});test("working",()=>{});test.skip("skipped",()=>{});test.todo("' +
                secret +
                ' todo");',
        );
      author(true);
      const stateDir = path.join(
        process.env.KIMEPOP_GUI_HOME,
        createHash("sha256").update(root).digest("hex"),
      );
      fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      const saved = path.join(stateDir, "operations.json");
      const oldRun = {
        kind: "tests",
        title: "Generated tests",
        status: "Failed",
        revision: "history",
        id: randomUUID(),
        started: 1,
        finished: 2,
        counts: { passed: 3, failed: 1, skipped: 9 },
        failures: [secret],
      };
      fs.writeFileSync(
        saved,
        JSON.stringify({
          version: 1,
          runs: [oldRun],
          files: [],
          events: [],
          inbox: [],
          receipts: [],
          plugins: [],
          schedules: [],
          storage: { types: [] },
          releases: [],
        }),
      );
      const browser = await chromium.launch();
      let server, page;
      const errors = [];
      const button = (name) => page.getByRole("button", { name, exact: true }).last();
      const close = async () => {
        if (page) await page.close();
        if (server) await new Promise((ok) => server.close(ok));
        server = page = null;
      };
      t.after(async () => {
        await close();
        await browser.close();
      });
      const open = async () => {
        server = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
        page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
        page.on("pageerror", (e) => errors.push(e.name));
        page.setDefaultTimeout(8000);
        const base = "http://127.0.0.1:" + server.address().port;
        await page.goto(base);
        await button("Open project").click();
        await button("Choose folder…").click();
        await button("Review changes").waitFor();
        await page.goto(base + "/?view=tests" + new URL(page.url()).hash);
        await button("View details").waitFor();
      };
      const status = () =>
        page.evaluate(async () =>
          (
            await fetch("/operations", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
              },
              body: '{"action":"status"}',
            })
          ).json(),
        );
      const capture = async (label) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "suites-" + (go ? "go" : "node") + "-" + label + ".png"),
          });
      };
      const verify = async (fail) => {
        const before = (await status()).runs[0].id;
        await button("Run tests").click();
        await button("Run tests").click();
        const deadline = Date.now() + 100000;
        let state;
        do {
          await page.waitForTimeout(350);
          state = await status();
        } while (Date.now() < deadline && (state.runs[0].id === before || !state.runs[0].finished));
        assert.notEqual(state.runs[0].id, before);
        const latest = state.runs[0];
        assert.equal(latest.status, fail ? "Failed" : "Passed");
        // Only the explicitly unfinished fixture contributes a TODO.
        assert.equal(latest.counts.todo, 1);
        assert.equal(latest.counts.skipped, 1);
        assert.equal(latest.counts.failed, fail ? 1 : 0);
        assert.ok(latest.counts.passed > 0);
        assert.ok(!JSON.stringify(state).includes(secret));
        const raw = fs.readFileSync(saved, "utf8");
        assert.ok(!raw.includes(secret) && !raw.includes(root));
        assert.deepEqual(JSON.parse(raw).runs[0].suites, latest.suites);
        assert.ok(latest.suites.length > 2);
        for (const k of ["passed", "failed", "skipped", "todo"])
          assert.equal(
            latest.counts[k],
            latest.suites.reduce((n, s) => n + s[k], 0),
          );
        assert.ok(
          latest.suites.some(
            (x) =>
              x.name ===
              (go ? "internal/modules/product" : "src/modules/product/tests/_generated/routes.test.js"),
          ),
        );
        const mine = latest.suites.find((x) => x.skipped === 1);
        assert.equal(mine.status, fail ? "Failed" : "Passed");
        assert.equal(mine.todo, 1);
        assert.equal(mine.failed, fail ? 1 : 0);
        if (!go) assert.equal(mine.name, "src/safety.test.js");
        return latest;
      };
      await open();
      const red = await verify(true);
      await close();
      await open();
      await button("View details").click();
      const drawer = page.getByRole("dialog", { name: "Run details" });
      const table = drawer.getByRole("table", { name: "Test suites" });
      await table.waitFor();
      assert.equal(await table.locator("tbody tr").count(), red.suites.length);
      const headers = table.locator("th[scope=col]");
      assert.equal(await headers.count(), 6);
      assert.equal(await table.evaluate((el) => getComputedStyle(el).fontVariantNumeric), "tabular-nums");
      const sort = (col) => table.getByRole("button", { name: col, exact: true });
      for (const [i, col] of ["Suite", "Result", "Passed", "Failed", "Skipped", "TODO"].entries()) {
        for (const order of ["ascending", "descending"]) {
          await sort(col).press("Enter");
          assert.equal(await headers.nth(i).getAttribute("aria-sort"), order);
          const vals = await table.locator("tbody tr td:nth-child(" + (i + 1) + ")").allInnerTexts();
          const expected = vals
            .slice()
            .sort((a, b) => a.localeCompare(b, "en", { numeric: true }) * (order === "ascending" ? 1 : -1));
          assert.deepEqual(vals, expected);
        }
      }
      assert.ok(!(await drawer.innerText()).includes(secret));
      await capture("failed");
      for (const width of [768, 560, 320]) {
        await page.setViewportSize({ width, height: width === 320 ? 550 : 860 });
        await page.emulateMedia({ colorScheme: "dark", forcedColors: width === 560 ? "active" : "none" });
        if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        await sort("Failed").press("Enter");
        await table.locator("tbody tr").first().scrollIntoViewIfNeeded();
        await capture(String(width));
        assert.deepEqual(
          await drawer.evaluate((el) =>
            [el, ...el.querySelectorAll("table,td,th,.ops-badge,button")]
              .filter((t) => t.scrollWidth > t.clientWidth + 1)
              .map((t) => [t.tagName, t.className, t.scrollWidth, t.clientWidth]),
          ),
          [],
        );
        assert.equal(
          await table
            .locator("th button")
            .evaluateAll((els) => new Set(els.map((el) => el.offsetHeight)).size),
          1,
        );
        await button("Run again").scrollIntoViewIfNeeded();
      }
      await page.keyboard.press("Escape");
      await close();
      author(false);
      await open();
      const green = await verify(false);
      assert.equal(green.counts.passed, red.counts.passed + 1);
      await page.reload();
      await button("View details").click();
      await page.getByRole("table", { name: "Test suites" }).waitFor();
      await capture("green");
      await page.keyboard.press("Escape");
      await button("Generated tests").click();
      await page.getByText("Skipped or TODO", { exact: true }).last().waitFor();
      assert.ok(!(await page.content()).includes(secret));
      await capture("legacy");
      assert.deepEqual(errors, []);

      await t.test(
        (go ? "Go" : "Jest") + " dashboard cancellation stops a running child and survives reload",
        async () => {
          await close();
          // The dashboard starts go test (which starts a separate binary) or Jest.
          // A cancelled label alone cannot prove those descendants stopped writing.
          const ready = path.join(dir, "child-ready");
          const release = path.join(dir, "child-release");
          const late = path.join(dir, "child-continued");
          const quote = JSON.stringify;
          const worker = `
          const fs = require("node:fs");
          fs.writeFileSync(${quote(ready)}, String(process.pid));
          const end = Date.now() + 30000;
          const timer = setInterval(() => {
            if (fs.existsSync(${quote(release)})) fs.writeFileSync(${quote(late)}, "continued");
            if (Date.now() >= end || fs.existsSync(${quote(late)})) clearInterval(timer);
          }, 20);
        `;
          fs.writeFileSync(
            file,
            go
              ? `package example
              import ("os"; "strconv"; "testing"; "time")
              func TestActive(t *testing.T) {
                if err := os.WriteFile(${quote(ready)}, []byte(strconv.Itoa(os.Getpid())), 0600); err != nil { t.Fatal(err) }
                for deadline := time.Now().Add(30*time.Second); time.Now().Before(deadline); time.Sleep(20*time.Millisecond) {
                  if _, err := os.Stat(${quote(release)}); err == nil {
                    _ = os.WriteFile(${quote(late)}, []byte("continued"), 0600)
                    return
                  }
                }
              }`
              : `test("active", () => new Promise(resolve => {
                 require("node:child_process").spawn(process.execPath, ["-e", ${quote(worker)}], {stdio:"ignore"})
                   .once("exit", resolve);
               }), 40000);`,
          );
          await open();
          await button("Run tests").click();
          await button("Run tests").click();
          const deadline = Date.now() + 90000;
          while (!fs.existsSync(ready) && Date.now() < deadline) await page.waitForTimeout(100);
          assert.ok(fs.existsSync(ready), "A real test process must be running");
          const active = (await status()).runs[0];
          assert.equal(active.status, "Running");
          await button("Cancel task").waitFor();
          assert.ok(await button("Run tests").isDisabled());
          for (const [run, confirmed] of [
            [oldRun.id, true],
            [active.id, "false"],
          ]) {
            const refused = await page.evaluate(
              async (payload) => {
                const response = await fetch("/operations", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
                  },
                  body: JSON.stringify(payload),
                });
                return !response.ok && (await response.text()).includes("Choose a running check");
              },
              { action: "cancel", id: randomUUID(), revision: active.revision, run, confirmed },
            );
            assert.ok(refused, "Refuse an old run ID or a missing explicit confirmation");
          }
          await button("Cancel task").click();
          await page.keyboard.press("Escape");
          assert.equal((await status()).runs[0].status, "Running");
          await button("Cancel task").click();
          const confirmation = page.getByRole("dialog", { name: "Cancel generated tests?" });
          assert.match(await confirmation.innerText(), /demo.+started/is);
          await confirmation.getByRole("button", { name: "Cancel task" }).click();
          await page.getByText("Cancelled", { exact: true }).first().waitFor();
          fs.writeFileSync(release, "continue");
          const pid = Number(fs.readFileSync(ready, "utf8"));
          assert.ok(Number.isSafeInteger(pid) && pid > 1);
          const alive = () => {
            try {
              return process.kill(pid, 0);
            } catch (e) {
              if (e.code === "ESRCH") return false;
              throw e;
            }
          };
          const timeout = Date.now() + 3000;
          while (alive() && Date.now() < timeout) await page.waitForTimeout(50);
          assert.ok(!fs.existsSync(late), "A test child continued writing after cancellation");
          assert.ok(!alive(), "The running child exited");
          await page.reload();
          await page.getByText("Cancelled", { exact: true }).first().waitFor();
          const latest = (await status()).runs[0];
          assert.equal(latest.id, active.id);
          assert.equal(latest.status, "Cancelled");
          assert.ok(!latest.suites && !latest.counts);
          assert.ok(!latest.message?.includes("dependencies"));
          assert.ok(await page.getByText("The last test run was cancelled.", { exact: true }).isVisible());
          assert.ok(await button("Run tests").isEnabled());
          await capture("cancelled");
          assert.deepEqual(errors, []);
        },
      );
    },
  );

test("a check cancelled before launch never starts project code", async () => {
  const { tool } = require("../gui/operation-runtime");
  const controller = new AbortController();
  controller.abort();
  let spawned = 0;
  const events = require("node:diagnostics_channel").channel("child_process");
  const listener = () => spawned++;
  events.subscribe(listener);
  try {
    await assert.rejects(tool(process.execPath, ["-e", ""], { signal: controller.signal }));
    assert.equal(spawned, 0);
  } finally {
    events.unsubscribe(listener);
  }
});

test(
  "a failed process group signal makes the outcome unknown",
  { skip: process.platform === "win32" },
  async (t) => {
    const { tool } = require("../gui/operation-runtime");
    const kill = process.kill;
    t.mock.method(process, "kill", (pid, signal) => {
      if (pid < -1 && signal === "SIGKILL") throw Object.assign(new Error("denied"), { code: "EPERM" });
      return kill.call(process, pid, signal);
    });
    const controller = new AbortController();
    const command = tool(process.execPath, ["-e", "console.log(1);setTimeout(()=>{},5000)"], {
      signal: controller.signal,
      lines: () => controller.abort(),
    });
    await assert.rejects(command, /^Error: Outcome unknown/);
  },
);

test("suite reporting separates setup failures and protects totals across a large private run", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-private-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const make = () => require("../gui/operation-tests")(root, false, []);
  const sample = {
    numTotalTests: 122,
    numPendingTests: 1,
    numTodoTests: 1,
    numPassedTests: 120,
    numFailedTests: 0,
    numFailedTestSuites: 1,
    testResults: Array.from({ length: 123 }, (_, index) => ({
      name: path.join(root, "src", "private-" + index + ".test.js"),
      status: index === 122 ? "failed" : "passed",
      assertionResults:
        index === 122
          ? []
          : [
              {
                status: index === 121 ? "todo" : index === 120 ? "pending" : "passed",
                title: "private-test-title",
              },
            ],
      message: "private-debug-output",
    })),
  };
  const report = make();
  report.jest(sample);
  const result = {};
  report.save(result);
  assert.deepEqual(result.counts, { passed: 120, failed: 0, skipped: 1, todo: 1 });
  assert.equal(result.suiteTotal, 123);
  assert.equal(result.suiteFailures, 1);
  assert.equal(result.suites[0].status, "Failed");
  assert.equal(result.suites[0].failed, 0);
  assert.equal(result.suites[1].todo, 1);
  assert.ok(!JSON.stringify(result).includes(root));
  assert.ok(!JSON.stringify(result).includes("private-"));
  assert.throws(() => make().jest({ ...sample, numFailedTests: 5 }));
  assert.throws(() => make().jest({ ...sample, numFailedTestSuites: 0 }));
});
