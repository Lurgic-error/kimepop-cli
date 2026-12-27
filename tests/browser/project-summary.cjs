// Real generated services and local HTTP calls. No external app or provider.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const serve = require("../../gui/server");

async function start(t, folder) {
  const host = await serve({ port: "0", chooseFolder: folder ? async () => folder : null });
  t.after(() => host.close());
  const origin = "http://127.0.0.1:" + host.address().port;
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  t.after(() => assert.deepEqual(errors, []));
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "summary-" + name + ".png") });
    assert.equal(
      await page.evaluate(() =>
        Math.max(
          0,
          document.documentElement.scrollWidth - innerWidth,
          document.querySelector("#editor").scrollWidth - document.querySelector("#editor").clientWidth,
        ),
      ),
      0,
    );
  };
  const toggle = page.locator("#editor summary").filter({ hasText: "Project summary" });
  const panel = page.locator("#editor .wb-summary");
  const value = (key) =>
    panel
      .locator("dt")
      .filter({ hasText: new RegExp("^" + key + "$") })
      .locator("..")
      .locator("dd");
  return { page, origin, toggle, panel, shot, value };
}

test("overview relationships agree with parent links and each possible reference destination", async () => {
  const { designCounts } = await import("../../gui/web/project-report.mjs");
  const { field } = await import("../../gui/web/design.mjs");
  const make = (name, fields) => ({ name, domain: "", statuses: [], fields });
  const modules = [
    make("ticket", [field("code", "string")]),
    make("line", [field("name", "string")]),
    make("ticket/report", [
      { ...field("forId", "polymorphicRef"), arg: "ticket,line" },
      { ...field("notes", "object"), properties: [field("body", "string")] },
      { ...field("lineId", "ref"), arg: "line" },
    ]),
  ];
  const counts = designCounts({ modules });
  assert.equal(counts.children, 1);
  assert.equal(counts.fields, 6);
  assert.equal(counts.refs, 4);
  modules.at(-1).fields[2].arg = "";
  assert.equal(designCounts({ modules }).refs, 3, "an unfinished reference has no endpoint");
});

test("overview summary counts the design, scopes archive outcomes and never invents live results", async (t) => {
  const { starter, field } = await import("../../gui/web/design.mjs");
  const d = starter();
  d.modules[0].fields.push({ ...field("categoryId", "ref"), arg: "category" });
  d.modules[0].behavior = { permissions: { read: "stock:inspect" } };
  d.modules.push({ name: "product/line", domain: "", fields: [field("code", "string")], statuses: [] });
  d.modules.push({
    name: "dispatch",
    domain: "",
    service: "shipping",
    fields: [field("label", "string")],
    statuses: [],
  });
  d.modules.push({
    name: "memo",
    domain: "",
    service: "shipping",
    fields: [field("body", "text")],
    statuses: [],
  });
  const { page, origin, toggle, panel, shot, value } = await start(t);
  const reads = [];
  page.on("request", (r) => {
    if (r.method() === "POST") reads.push(new URL(r.url()).pathname);
  });
  await page.addInitScript((input) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(input));
  }, d);
  await page.goto(origin + "/?view=overview");
  await page.locator("#editor .wb-tree").waitFor();
  await shot("draft-arrival");
  assert.equal(await toggle.count(), 1, "the overview needs a project summary");
  await toggle.press("Enter");
  await value("Validation").getByText("Passed", { exact: true }).waitFor();
  assert.match(await value("Services").innerText(), /^2$/);
  assert.equal(await value("Modules").innerText(), "6 total · 1 submodule");
  assert.equal(await value("Fields").innerText(), String(d.modules.reduce((n, m) => n + m.fields.length, 0)));
  assert.equal(
    await value("Relationships").innerText(),
    "2",
    "one stored reference and one submodule parent",
  );
  assert.match(await value("Permission coverage").innerText(), /2 explicit/);
  assert.match(await value("API operations").innerText(), /^[1-9]\d*$/);
  assert.match(await value("Workflows").innerText(), /^1 /);
  assert.match(await value("Pending migrations").innerText(), /Open .*project/);
  assert.match(await value("Automated tests").innerText(), /Open .*project/);
  assert.match(await value("Generation").innerText(), /No archive/);
  await shot("draft-open");
  assert.deepEqual(
    reads.filter((r) => ["/operations", "/database", "/fields/revision", "/generate"].includes(r)),
    [],
  );
  const download = page.waitForEvent("download", { timeout: 90000 });
  await page.getByRole("button", { name: "Generate project", exact: true }).click();
  await download;
  await page.getByRole("heading", { name: "Project generated" }).waitFor();
  await page.keyboard.press("Escape");
  await value("Generation")
    .getByText(/Archive generated/)
    .waitFor();
  await shot("archive-ready");
  await toggle.press("Space");
  assert.equal(await panel.getAttribute("open"), null);
  await page.goto(origin + "/?view=overview");
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem("kimepop.design.1"));
    d.modules[0].fields[0].name = "";
    localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  });
  await page.reload();
  await toggle.waitFor();
  if ((await panel.getAttribute("open")) === null) await toggle.click();
  await page.waitForFunction(() => document.querySelector(".wb-summary dd") !== null);
  await shot("draft-issue-preview");
  await value("Validation")
    .getByText(/Check /)
    .first()
    .waitFor();
  assert.doesNotMatch(await value("Validation").innerText(), /Passed/);
  assert.equal(reads.filter((r) => r === "/generate").length, 1);
  await shot("draft-issue");
});

test("summary and Generate both locate the offending field under the right service", async (t) => {
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const { field } = await import("../../gui/web/design.mjs");
  const make = (owner, name) => ({
    name: "entry",
    ...(owner ? { service: owner } : {}),
    domain: "",
    statuses: [],
    fields: [field(name, "string")],
  });
  const d = {
    version: 1,
    name: "catalog",
    database: "sqlite",
    nodeDatabase: "sqlite",
    runtime: "go",
    enterprise: false,
    modules: [make(null, "ownLabel"), make("billing", "")],
  };
  d.architecture = architectureFor(d);
  const owner = d.architecture.services.find((s) => s.name === "billing");
  const { page, origin, toggle, shot, value } = await start(t);
  await page.addInitScript((input) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(input));
  }, d);
  await page.goto(origin + "/?view=overview");
  await toggle.press("Enter");
  await value("Validation")
    .getByText(/Check /)
    .first()
    .waitFor();
  const assertTarget = async () => {
    await page.waitForURL((url) => url.searchParams.get("module") === "entry", { timeout: 3500 });
    assert.equal(new URL(page.url()).searchParams.get("memberId"), owner.id);
    const input = page.locator("#module tbody input").first();
    await input.waitFor();
    assert.equal(await input.inputValue(), "");
    assert.equal(await input.evaluate((e) => document.activeElement === e), true);
  };
  assert.match(await value("Validation").innerText(), /entry.+Enter a field name/);
  await page.getByRole("button", { name: "Generate project", exact: true }).click();
  await assertTarget();
  await page.goBack();
  await value("Validation")
    .getByText(/Check /)
    .first()
    .waitFor();
  assert.equal(
    await page.locator(".wb-summary-tools button:focus").count(),
    0,
    "restoring a summary must not pull focus to Refresh",
  );
  await shot("owner-issue");
  await value("Validation")
    .getByRole("button", { name: /billing.*entry/ })
    .press("Enter");
  await assertTarget();
});

for (const runtime of ["node", ...(process.env.KIMEPOP_GO ? ["go"] : [])])
  test(
    runtime + " overview reports a reviewed pending revision and a real test outcome for this folder only",
    { timeout: 600000 },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-overview-"));
      const root = path.join(dir, "tickets"),
        home = path.join(dir, "private");
      const previous = process.env;
      process.env = { ...previous, KIMEPOP_GUI_HOME: home };
      t.after(() => {
        process.env = previous;
        fs.rmSync(dir, { force: true, recursive: true });
      });
      const [executable, ...prefix] =
        runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) =>
        execFileSync(executable, [...prefix, ...args], { cwd, stdio: "pipe", timeout: 120000 });
      run(dir, "new", "tickets", "--db", "sqlite");
      run(root, "m", "ticket", "-f", "label:string!");
      run(root, "migrate", "create", "initial");
      const db = path.join(dir, "private-review.sqlite");
      fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + db + "\nDB_DRIVER=sqlite\n", {
        mode: 0o600,
      });
      execFileSync(executable, [...prefix, "migrate", "apply"], {
        cwd: root,
        env: { ...process.env, DATABASE_URL: db, DB_DRIVER: "sqlite" },
        stdio: "pipe",
      });
      run(root, "m", "line", "-f", "code:string!");
      run(root, "migrate", "create", "lines");
      const before = fs.readFileSync(db);
      const { page, origin, toggle, shot, value } = await start(t, root);
      let token = "";
      async function post(route, body = {}, expected = 200) {
        const response = await fetch(origin + route, {
          method: "POST",
          headers: {
            Origin: origin,
            "X-Kimepop-Session": token,
            "Content-Type": "application/json",
            Connection: "close",
          },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        assert.equal(
          response.status,
          expected,
          route + " " + body.action + " " + response.status + (response.ok ? "" : " " + text.slice(0, 106)),
        );
        if (response.ok) return JSON.parse(text);
      }
      token = (await post("/choose")).session;
      const { revision } = await post("/project");
      const status = (extra = {}, expected) =>
        post("/operations", { action: "projectOverview", revision, ...extra }, expected);
      assert.deepEqual(await status(), { revision, tests: null, migration: null });
      assert.ok(fs.readFileSync(db).equals(before), "overview must preserve the database");
      await status({ revision: "stale" }, 422);
      await status({ scope: "other" }, 422);
      await page.goto(origin + "/?view=overview#project=" + token);
      await toggle.press("Enter");
      await value("Pending migrations")
        .getByText(/No current review/)
        .waitFor();
      await value("Automated tests")
        .getByText(/No run/)
        .waitFor();
      assert.ok(fs.readFileSync(db).equals(before));
      const review = await post("/fields/revision", { revision, wholeProject: true });
      assert.equal(review.versions.filter((v) => v.phase === "pending").length, 1);
      const current = await status();
      assert.equal(current.migration.pending, 1);
      assert.equal(current.migration.state, "compared");
      assert.deepEqual(Object.keys(current.migration).sort(), ["at", "pending", "state"]);
      assert.ok(!JSON.stringify(current).includes("private-review"));
      // A restore can replace the file and preserve both the profile and its path.
      fs.copyFileSync(db, db + ".restored");
      fs.renameSync(db + ".restored", db);
      const restored = await status();
      await post("/fields/apply", { id: review.id, kind: review.kind, confirmed: true }, 422);
      assert.equal(restored.migration, null, "do not reuse a review for a replaced database");
      assert.ok(fs.readFileSync(db).equals(before), "stale approval must not affect a restored file");
      await post("/fields/revision", { revision, wholeProject: true });
      assert.equal((await status()).migration.pending, 1);
      const id = randomUUID();
      await post("/operations", { action: "run", task: "tests", revision, id });
      let last;
      const deadline = Date.now() + 480000;
      do {
        last = await status();
        if (last.tests && last.tests.status !== "Running") break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      } while (Date.now() < deadline);
      assert.equal(last.tests?.status, "Passed");
      assert.ok(last.tests.passed > 0);
      assert.equal(last.tests.failed, 0);
      assert.deepEqual(Object.keys(last.tests).sort(), ["failed", "passed", "skipped", "started", "status"]);
      const refresh = page.getByRole("button", { name: "Refresh project summary" });
      // Hold a real response, collapse the disclosure, and fail the next read.
      // A late success must not repopulate the failed request's stale counts.
      let calls = 0,
        release,
        started,
        responded;
      const resume = new Promise((resolve) => (release = resolve));
      const paused = new Promise((resolve) => (started = resolve));
      const completed = new Promise((resolve) => (responded = resolve));
      const intercept = async (route) => {
        if (route.request().postDataJSON()?.action !== "projectOverview") return route.continue();
        ++calls;
        if (calls === 1) {
          const response = await route.fetch();
          started();
          await resume;
          await route.fulfill({ response });
          responded();
        } else if (calls === 2) await route.fulfill({ status: 503, body: "Read unavailable" });
        else await route.continue();
      };
      await page.route("**/operations", intercept);
      await refresh.press("Enter");
      await paused;
      await toggle.press("Space");
      await value("Validation").waitFor({ state: "detached" });
      await toggle.press("Space");
      await page
        .getByRole("alert")
        .getByText(/Could not read saved results/)
        .waitFor();
      release();
      await completed;
      await page.waitForLoadState("networkidle");
      assert.equal(await value("Pending migrations").innerText(), "Unavailable");
      assert.equal(await value("Automated tests").innerText(), "Unavailable");
      await shot(runtime + "-unavailable");
      assert.equal(calls, 2);
      await page.unroute("**/operations", intercept);
      await refresh.click();
      await value("Automated tests")
        .getByText(/Passed/)
        .waitFor();
      await value("Pending migrations")
        .getByText(/1 pending/)
        .waitFor();
      for (const [width, height, size, colorScheme] of [
        [1440, 950, 1, "light"],
        [768, 850, 1, "dark"],
        [320, 660, 2, "dark"],
      ]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme, forcedColors: width === 320 ? "active" : "none" });
        await page.evaluate((s) => (document.documentElement.style.fontSize = s * 100 + "%"), size);
        await value("Automated tests").scrollIntoViewIfNeeded();
        await shot(runtime + "-" + width);
      }
      fs.writeFileSync(
        path.join(root, ".env"),
        "DATABASE_URL=" + path.join(dir, "other.sqlite") + "\nDB_DRIVER=sqlite\n",
      );
      assert.equal((await status()).migration, null);
      await refresh.press("Enter");
      await value("Pending migrations")
        .getByText(/No current review/)
        .waitFor();
      assert.equal(await refresh.evaluate((e) => e === document.activeElement), true);
      run(root, "m", "customer", "-f", "label:string!");
      await status({}, 422);
      await refresh.press("Enter");
      await page
        .getByRole("alert")
        .getByText(/changed|reopen/i)
        .first()
        .waitFor();
      assert.equal(
        await value("Automated tests")
          .getByText(/Passed/)
          .count(),
        0,
      );
      t.diagnostic(
        runtime + " passed suites " + last.tests.passed + " and one real pending SQLite migration",
      );
    },
  );
