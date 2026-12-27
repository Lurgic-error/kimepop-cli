// Exercise history traversal, native dialogs and optimistic updates on actual console state.
const test = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");

test("History return and schedule edits retain the exact target", { timeout: 90000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-history-"));
  const root = path.join(tmp, "demo");
  const old = { ...process.env };
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(tmp, "state"),
    NODE_ENV: "test",
    AUTH_MODE: "dev",
    LOG_LEVEL: "silent",
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(root, "demo.db"),
  });
  execFileSync(process.execPath, [require.resolve("../../bin/cli"), "new", "demo", "--db", "sqlite"], {
    cwd: tmp,
    stdio: "pipe",
  });
  const release = path.join(tmp, "suite-done");
  fs.writeFileSync(
    path.join(root, "src", "history.test.js"),
    `test("wait for history navigation",async()=>{
    const fs=require("node:fs");
    for(let i=0;i<300 && !fs.existsSync(${JSON.stringify(release)});i++) await new Promise(resolve=>setTimeout(resolve,80));
    expect(fs.existsSync(${JSON.stringify(release)})).toBe(true);
  },30000);`,
  );
  const app = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    app.close();
    process.env = old;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 740 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.setDefaultTimeout(5000);
  const base = "http://127.0.0.1:" + app.address().port;
  const button = (name) => page.getByRole("button", { name, exact: true }).last();
  const click = (name) => button(name).click();
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "ops-history-" + name + ".png") });
  };
  await page.goto(base + "/");
  await click("Open project");
  await click("Choose folder…");
  await button("Review changes").waitFor();
  const hash = new URL(page.url()).hash;
  const pathTo = (view) => base + "/?view=" + view + hash;
  const call = (action, data = {}) =>
    page.evaluate(
      async ({ action, data }) => {
        const send = (url, body) =>
          fetch("/" + url, {
            method: "POST",
            headers: {
              "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          });
        const { revision } = await (await send("project", {})).json();
        const result = await send("operations", {
          revision,
          action,
          confirmed: true,
          id: crypto.randomUUID(),
          ...data,
        });
        if (!result.ok) throw Error("Operation failed " + result.status);
        return result.json();
      },
      { action, data },
    );
  const jump = async (value, view) => {
    await page.keyboard.press("Control+k");
    await page.getByLabel("Search tools").fill(value);
    await page.keyboard.press("Enter");
    await page.waitForURL(new RegExp("view=" + view));
  };
  const schedules = [];
  for (const minutes of [40, 70]) {
    const result = await call("schedule", { minutes, task: "integrity" });
    schedules.push(result.schedules.at(-1).id);
  }
  for (const task of ["integrity", "backupCheck", "integrity"]) {
    await call("run", { task });
    for (let i = 0; i < 40; i++) {
      if (!(await call("status")).current) break;
      await page.waitForTimeout(50);
    }
  }
  const runs = (await call("status")).runs;
  assert.equal(runs.length, 3);
  await page.goto(pathTo("jobs"));
  const main = page.locator("#editor");
  await page.locator(".ops-table").waitFor();
  await t.test("Filter, sort, drawer, URL and browser Back", async () => {
    assert.equal(await page.getByText("0 enabled background schedules", { exact: true }).count(), 1);
    await click("Start worker");
    assert.equal(await page.getByText(/0 enabled schedules/).count(), 1);
    await click("Cancel");
    const search = page.getByLabel("Filter runs");
    await search.fill("missing status");
    await page.getByText("No matching runs.").waitFor();
    await click("Clear filter");
    await search.fill("file verification");
    const rows = page.locator(".ops-table tbody tr");
    assert.equal(await rows.count(), 2);
    for (const width of [768, 320, 1440]) {
      await page.setViewportSize({ width, height: 740 });
      await page.emulateMedia({
        colorScheme: width === 1440 ? "light" : "dark",
        reducedMotion: "reduce",
        forcedColors: width === 320 ? "active" : "none",
      });
      await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
      await search.scrollIntoViewIfNeeded();
      const metrics = await page.locator(".ops-run-search").evaluate((el) => ({
        controls: [...el.children].map((c) => [c.offsetTop, c.offsetHeight]),
        fits: el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1,
      }));
      assert.ok(
        metrics.controls.every(([, height]) => height < 120),
        "oversized filter controls at " + width,
      );
      assert.ok(metrics.fits, "history overflows at " + width);
      assert.ok(await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "editor at " + width);
      for (const [top, height] of metrics.controls)
        assert.ok(metrics.controls.every(([y, h]) => top !== y || height === h));
      const headers = page.locator(".ops-table thead");
      assert.ok(
        await headers.evaluate((el) => el.clientHeight >= 40 && getComputedStyle(el).clipPath === "none"),
        "sorting clipped at " + width,
      );
      const headings = await headers
        .locator("button")
        .evaluateAll((items) => items.map((b) => [b.offsetTop, b.offsetHeight]));
      for (const [top, height] of headings)
        assert.ok(
          height <= 64 &&
            headings.every(([y, h]) => Math.abs(top - y) >= Math.min(height, h) || h === height),
          "Sort label wraps at " + width,
        );
      await shot("filter-" + width);
      if (width === 320) {
        const sort = page.locator('[data-sort="title"]');
        await sort.click();
        assert.equal(await page.locator("th[aria-sort=ascending] button").getAttribute("data-sort"), "title");
        await page.locator('[data-sort="started"]').click();
        await page.locator('[data-sort="started"]').click();
      }
    }
    await page.locator('[data-sort="started"]').click();
    const row = rows.last().getByRole("button");
    await row.click();
    const details = page.getByRole("dialog", { name: "Run details" });
    await details.getByText(runs[0].id).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await row.evaluate((el) => el === document.activeElement));
    const top = await main.evaluate((el) => el.scrollTop);
    assert.ok(top > 0);
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
    await shot("sorted");
    await jump("server", "server");
    await page.goBack();
    await page.waitForFunction(() => document.activeElement?.closest("[data-return-key]"));
    assert.equal(await search.inputValue(), "file verification");
    assert.equal(await rows.count(), 2);
    assert.equal(await page.locator("th[aria-sort=ascending] button").getAttribute("data-sort"), "started");
    assert.equal(await main.evaluate((el) => el.scrollTop), top);
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
    assert.ok(await row.evaluate((el) => el === document.activeElement));
    await shot("returned");
    await row.press("Enter");
    await details.getByText(runs[0].id).waitFor();
    await page.keyboard.press("Escape");
    await page.reload();
    await search.waitFor();
    assert.equal(await search.inputValue(), "file verification");
  });
  await t.test("A live Jest result leaving the filter focuses the heading on return", async () => {
    await page.setViewportSize({ width: 1440, height: 740 });
    await page.goto(pathTo("tests"));
    await click("Run tests");
    await page.getByRole("dialog").getByRole("button", { name: "Run tests" }).click();
    await page.getByLabel("Filter runs").fill("running");
    await page.locator('[data-sort="title"]').click();
    const row = page.locator(".ops-table tbody tr button");
    await row.click();
    await page.keyboard.press("Escape");
    await jump("jobs", "jobs");
    await page.getByLabel("Filter runs").fill("running");
    const duration = page.getByRole("columnheader", { name: "Duration" });
    assert.equal(await duration.count(), 0, "No empty duration column in an active-only history");
    await click("Clear filter");
    assert.equal(await duration.count(), 1);
    fs.writeFileSync(release, "go");
    for (let i = 0; i < 180; i++) {
      if (!(await call("status")).current) break;
      await page.waitForTimeout(120);
    }
    const finished = (await call("status")).runs[0];
    assert.equal(finished.status, "Passed");
    await page.goBack();
    await page.getByText("No matching runs.").waitFor();
    await page.waitForFunction(() => document.activeElement?.tagName === "H1");
    await page.getByText("The previous item is no longer in this view.").waitFor();
    await click("Clear filter");
    await row.click();
    const result = page.getByRole("dialog", { name: "Run details" });
    await result.getByText(finished.id, { exact: true }).waitFor();
    assert.equal(await result.locator(".body > .ops-badge").innerText(), finished.status);
    const suites = result.getByRole("table", { name: "Test suites" });
    assert.ok((await suites.locator("tbody tr").count()) > 0);
    await page.keyboard.press("Escape");
  });
  await t.test("Editing the second schedule withstands a history traversal and validation", async () => {
    await page.goto(pathTo("server"));
    await button("Start server").waitFor();
    await jump("jobs", "jobs");
    await button("Edit").click();
    const minutes = page.getByLabel("Interval in minutes");
    assert.equal(await minutes.inputValue(), "70");
    await minutes.fill("25");
    await page.evaluate(() => history.back());
    await click("Keep editing");
    assert.equal(new URL(page.url()).search, "?view=jobs");
    assert.equal(await minutes.inputValue(), "25");
    await page.setViewportSize({ width: 320, height: 410 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await minutes.fill("0");
    await click("Save schedule");
    const alert = page.locator("dialog[open] [role=alert]");
    await page.getByText(/Choose a task and an interval/).waitFor();
    assert.ok(
      await alert.evaluate(
        (e) => e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().bottom <= innerHeight,
      ),
    );
    await shot("validation");
    await minutes.fill("25");
    await click("Cancel");
    await click("Keep editing");
    await page.keyboard.press("Escape");
    await click("Keep editing");
    assert.equal(await minutes.inputValue(), "25");
    let releaseSave;
    const block = new Promise((resolve) => (releaseSave = resolve));
    await page.route("**/operations", async (route) => {
      if (route.request().postDataJSON().action === "schedule") await block;
      await route.continue();
    });
    const sent = page.waitForRequest(
      (r) => r.url().endsWith("/operations") && r.postDataJSON().action === "schedule",
    );
    await click("Save schedule");
    const payload = (await sent).postDataJSON();
    try {
      assert.equal(payload.schedule, schedules[1]);
      assert.equal(payload.minutes, 25);
      assert.ok(await minutes.isDisabled(), "the reviewed target must remain locked while saving");
    } finally {
      releaseSave();
    }
    await page.locator("dialog[open]").waitFor({ state: "hidden" });
    const updated = (await call("status")).schedules;
    assert.deepEqual(
      updated.map((s) => s.id),
      schedules,
    );
    assert.deepEqual(
      updated.map((s) => s.minutes),
      [40, 25],
    );
    assert.ok(
      await button("Edit").evaluate((el) => el === document.activeElement),
      "Edited schedule regains focus",
    );
    await button("Edit").click();
    assert.equal(await minutes.inputValue(), "25");
    await minutes.fill("26");
    await page.evaluate(() => history.back());
    await click("Discard changes");
    await page.waitForURL(/view=server/);
    assert.equal((await call("status")).schedules.at(-1).minutes, 25);
  });
  await t.test(
    "Local file versions survive interrupted navigation without duplicate submission",
    async () => {
      await page.setViewportSize({ width: 768, height: 700 });
      await page.goto(pathTo("server"));
      await button("Start server").waitFor();
      await jump("file storage", "files");
      const choose = async (contents) => {
        await click("Upload file");
        await page
          .locator("dialog input[type=file]")
          .setInputFiles({ name: "same.txt", mimeType: "text/plain", buffer: Buffer.from(contents) });
      };
      await choose("remove me");
      await click("Remove file");
      await page.keyboard.press("Escape");
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
      for (const content of ["first", "next"]) {
        await choose(content);
        await page.evaluate(() => history.back());
        await click("Keep editing");
        assert.equal(new URL(page.url()).search, "?view=files");
        await page.locator("dialog").getByText("same.txt", { exact: true }).waitFor();
        await click("Store file");
        await page.locator("dialog[open]").waitFor({ state: "hidden" });
      }
      const versions = page.locator(".ops-version");
      assert.equal(await versions.count(), 2);
      const oldest = versions.filter({ hasText: /v1 · text/ });
      const pending = page.waitForEvent("download");
      await oldest.getByRole("button", { name: "Download", exact: true }).click();
      assert.equal(fs.readFileSync(await (await pending).path(), "utf8"), "first");
      await oldest.getByRole("button", { name: "Delete", exact: true }).click();
      await page
        .locator("dialog")
        .getByText(/same.txt v1/)
        .waitFor();
      await page.keyboard.press("Escape");
      assert.equal((await call("status")).files.length, 2);
    },
  );
  assert.deepEqual(errors, []);
});
