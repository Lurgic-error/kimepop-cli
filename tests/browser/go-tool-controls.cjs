const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const test = require("node:test");
const { browserType } = require("./fixture-engine.cjs");
const workspace = require("../fixtures/go-workspace.cjs");
const open = require("../fixtures/go-workspace-console.cjs");
const identity = require("../fixtures/go-workspace-identity.cjs");
const initialize = require("../fixtures/go-init.cjs");
const { fixture } = require("../fixtures/module-regeneration.cjs");
const enabled = { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 160000 };
const pending = "kimepop.go.init.pending.1";
const hasReceipt = (page) => page.evaluate((key) => sessionStorage.getItem(key) !== null, pending);
const focused = (element) => element.evaluate((el) => el === document.activeElement);

async function visit(t, url) {
  const browser = await browserType.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(40000);
  const button = (name, area = page) => area.getByRole("button", { name, exact: true }).first();
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "go-controls-" + name + ".png") });
  };
  await page.goto(url);
  const size = async (width) => {
    await page.setViewportSize({ width, height: width === 320 ? 600 : 900 });
    await page.emulateMedia({
      colorScheme: width === 1440 ? "light" : "dark",
      forcedColors: width === 900 ? "active" : "none",
    });
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
  };
  return { page, button, dialog, shot, size };
}

async function fits(area) {
  assert.ok(
    await area.evaluate((dialog) => {
      const elements = [dialog, ...dialog.querySelectorAll("header,.body,footer,button")];
      for (const item of elements.filter((el) => el.getClientRects().length)) {
        const r = item.getBoundingClientRect();
        if (item.scrollWidth > item.clientWidth + 1 || r.left < -1 || r.right > innerWidth + 1) return false;
      }
      const buttons = [...dialog.querySelectorAll("footer button")].map((el) => el.getBoundingClientRect());
      return buttons.every(
        (r) => r.bottom <= innerHeight + 1 && (r.top !== buttons[0].top || r.height === buttons[0].height),
      );
    }),
    "Dialog fits and adjacent footer actions have equal heights",
  );
}

async function expectNext(row, keyboard) {
  assert.ok(await focused(row), "Show more files must focus the first new file");
  if (keyboard)
    assert.ok(
      await row.evaluate((el) => {
        const style = getComputedStyle(el);
        return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2;
      }),
      "The keyboard focus indicator must identify the next file",
    );
  assert.ok(
    await row.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const body = el.closest(".body").getBoundingClientRect();
      if (rect.top < body.top - 1 || rect.bottom > body.bottom + 1) return false;
      return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }),
    "The next file must be fully visible inside the review drawer",
  );
}

async function reviewFiles(area, selector, files, shot) {
  const rows = area.locator(selector);
  const more = area.getByRole("button", { name: "Show more files", exact: true });
  await more.waitFor();
  const visible = () => rows.locator("code").allTextContents();
  assert.ok(files.length > 60);
  assert.deepEqual(await visible(), files.slice(0, 60));
  for (let start = 60; start < files.length; start += 60) {
    if (start === 120) await more.click();
    else await more.press("Enter");
    assert.deepEqual(await visible(), files.slice(0, start + 60));
    if (start === 60) await shot();
    await expectNext(rows.nth(start), start !== 120);
  }
  assert.equal(await more.count(), 0);
  await fits(area);
}

test(
  "Go workspace file pages match the created files and the service count opens the directory",
  enabled,
  async (t) => {
    const f = workspace(t);
    const app = await open(t, f);
    const { page, button, dialog, size, shot } = await visit(t, app.url);
    await size(768);
    const plan = page.waitForResponse(
      (r) => r.url().endsWith("/go-workspace") && r.request().postDataJSON().action === "review",
    );
    await button("Review creation").click();
    const files = (await (await plan).json()).files.map((row) => row.name);
    const review = dialog("Create workspace");
    await reviewFiles(review, ".go-file-list li", files, () => shot("workspace-more"));
    const search = review.getByLabel("Find changed files");
    const more = button("Show more files", review);
    const rows = review.locator(".go-file-list li");
    const stock = files.filter((name) => name.includes("services/stock/"));
    await size(320);
    await search.fill("services/absent/");
    await review.getByText("No matching files.", { exact: true }).waitFor();
    assert.equal(await more.count(), 0);
    await search.fill("services/STOCK/");
    assert.deepEqual(await rows.locator("code").allTextContents(), stock.slice(0, 60));
    await more.press("Enter");
    await shot("workspace-narrow");
    await expectNext(rows.nth(60), true);
    assert.deepEqual(await rows.locator("code").allTextContents(), stock.slice(0, 120));
    await fits(review);
    await size(900);
    await search.fill("");
    assert.deepEqual(await rows.locator("code").allTextContents(), files.slice(0, 60));
    await more.press("Enter");
    await expectNext(rows.nth(60), true);
    await shot("workspace-contrast");
    await size(768);
    await search.fill("go.work");
    await review.getByText("go.work", { exact: true }).waitFor();
    await shot("workspace-filter");
    assert.ok(!fs.existsSync(f.output));
    await button("Create workspace", review).click();
    await page.getByText("Workspace created", { exact: true }).waitFor();
    assert.ok(files.every((name) => fs.statSync(path.join(f.output, name)).isFile()));
    await size(1440);
    await button("3 services").press("Enter");
    await page.waitForURL((url) => url.searchParams.get("tab") === "services");
    for (const name of ["billing", "carrier", "stock"]) await button("View " + name).waitFor();
    await button("Project builder").click();
    await page.waitForURL((url) => !url.hash && url.searchParams.get("view") !== "go-workspace");
    await button("Open project").waitFor();
    assert.ok(!(await page.locator("body").evaluate((el) => el.classList.contains("go-manifest"))));
  },
);

test(
  "Stale Go upgrade report returns focus to the project tools without replacing local edits",
  enabled,
  async (t) => {
    const f = fixture(t, true);
    const { session, origin } = await f.launch();
    const { page, button, dialog, shot } = await visit(t, origin + "/?view=overview#project=" + session);
    await button("Project tools").press("Enter");
    const trigger = button("Upgrade report", dialog("Project tools"));
    await trigger.waitFor();
    f.change("product", "addedAfterLoad");
    const file = path.join(f.root, f.filename("product"));
    const preserved = fs.readFileSync(file);
    const reply = page.waitForResponse((r) => r.url().endsWith("/source/upgrade-report"));
    await trigger.press("Enter");
    assert.equal((await reply).status(), 422);
    const report = dialog("Upgrade report");
    await report.getByText("Report unavailable", { exact: true }).waitFor();
    await shot("changed");
    await button("Back to project tools", report).press("Enter");
    await report.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement.textContent.trim() === "Upgrade report");
    assert.ok(await focused(trigger));
    assert.deepEqual(fs.readFileSync(file), preserved);
  },
);

async function startInit(t, host) {
  const ui = await visit(t, host.origin);
  const actions = [];
  ui.page.on("request", (req) => {
    if (req.url().endsWith("/go-init")) actions.push(req.postDataJSON().action);
  });
  await ui.button("Open project").click();
  await ui.button("Initialize Go folder…").click();
  const form = ui.dialog("Initialize Go project");
  await ui.button("Database · PostgreSQL", form).press("Enter");
  await form.getByRole("option", { name: "SQLite", exact: true }).click();
  return {
    ...ui,
    actions,
    choose: ui.button("Choose empty folder…", form),
    review: ui.dialog("Review Go project"),
  };
}

test(
  "Go initialization pages the preview, withdraws on Back and closes the saved receipt once",
  enabled,
  async (t) => {
    const host = await initialize(t);
    const { page, button, dialog, choose, review, actions, shot, size } = await startInit(t, host);
    const preview = page.waitForResponse((r) => r.url().endsWith("/go-init"));
    await choose.click();
    const { files, id, session } = await (await preview).json();
    await reviewFiles(review, ".go-tool-list li", files, () => shot("init-more"));
    await size(320);
    await review.getByLabel("Find files").fill("internal/");
    await button("Show more files", review).press("Enter");
    await shot("init-narrow");
    await expectNext(review.locator(".go-tool-list li").nth(60), true);
    await size(1440);
    const cancel = page.waitForResponse((r) => r.url().endsWith("/go-init"));
    await button("Back", review).press("Enter");
    assert.equal((await (await cancel).json()).state, "cancelled");
    assert.equal((await host.call({ action: "status", id }, session)).state, "cancelled");
    await page.waitForFunction(() => document.activeElement.textContent.trim() === "Choose empty folder…");
    assert.ok(await focused(choose));
    assert.deepEqual(fs.readdirSync(host.root), []);
    await button("Database · SQLite").waitFor();
    // Both editions may have identical paths. Follow the second approval
    // through publication and check the selected edition on disk.
    await dialog("Initialize Go project").getByRole("checkbox", { name: "Enterprise", exact: true }).check();
    const nextReply = (action) =>
      page.waitForResponse((r) => r.url().endsWith("/go-init") && r.request().postDataJSON().action === action);
    const [second] = await Promise.all([nextReply("preview"), choose.click()]);
    const approved = await second.json();
    assert.equal(approved.state, "ready");
    assert.notEqual(approved.id, id);
    assert.ok(approved.session && approved.session !== session);
    assert.equal(approved.enterprise, true);
    assert.equal(approved.database, "sqlite");
    const [apply] = await Promise.all([nextReply("apply"), button("Create files", review).click()]);
    assert.equal(apply.status(), 200);
    assert.equal(apply.request().postDataJSON().id, approved.id);
    const saved = await apply.json();
    assert.equal(saved.state, "saved");
    assert.equal(saved.id, approved.id);
    assert.equal(saved.count, approved.files.length);
    assert.deepEqual(await host.call({ action: "status", id: approved.id }, approved.session), saved);
    assert.equal((await host.call({ action: "status", id }, session)).state, "cancelled");
    const receipt = dialog("Go project");
    await receipt.getByText("Go project initialized", { exact: true }).waitFor();
    await size(320);
    await fits(receipt);
    await shot("init-saved");
    await button("Done", receipt).click();
    await receipt.waitFor({ state: "hidden" });
    assert.ok(!(await hasReceipt(page)));
    const journal = ".kimepop/.gui-backups/" + approved.id + "/added.json";
    const created = fs.readdirSync(host.root, { recursive: true })
      .filter((name) => fs.lstatSync(path.join(host.root, name)).isFile())
      .map((name) => name.split(path.sep).join("/"));
    assert.deepEqual(created.sort(), [...approved.files, ".kimepop/.gui-backups/.gitignore", journal].sort());
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(host.root, journal))).sort(), approved.files);
    const config = JSON.parse(fs.readFileSync(path.join(host.root, "kimepop.json")));
    assert.equal(config.database, approved.database);
    assert.equal(config.enterprise, approved.enterprise);
    assert.deepEqual(actions, ["preview", "cancel", "preview", "apply"]);
  },
);

test(
  "Interrupted Go initialization preserves the competing file until the folder is checked",
  enabled,
  async (t) => {
    const host = await initialize(t);
    const { page, button, review, choose, actions, shot } = await startInit(t, host);
    await choose.press("Enter");
    const file = path.join(host.root, "README.md");
    const link = fs.linkSync;
    // Insert a real late owner file at the exclusive publication boundary.
    const collision = t.mock.method(fs, "linkSync", (from, to) => {
      if (to === file) fs.writeFileSync(to, "Preserve this edit", { flag: "wx" });
      return link(from, to);
    });
    try {
      await button("Create files", review).click();
      await page.getByText("Initialization interrupted", { exact: true }).waitFor();
    } finally {
      collision.mock.restore();
    }
    assert.ok(await hasReceipt(page));
    await page.reload();
    await page.getByText("Initialization interrupted", { exact: true }).waitFor();
    await shot("init-interrupted");
    assert.deepEqual(fs.readdirSync(host.root).sort(), [".kimepop", "README.md"]);
    assert.equal(fs.readFileSync(file, "utf8"), "Preserve this edit");
    assert.ok(!fs.existsSync(path.join(host.root, ".kimepop", "state.json")));
    await button("I checked the folder").press("Enter");
    assert.ok(!(await hasReceipt(page)));
    assert.deepEqual(actions, ["preview", "apply", "status"]);
  },
);

test("Damaged and orphaned Go receipts require a folder check and never reapply", enabled, async (t) => {
  const host = await initialize(t);
  const { page, button, shot, size } = await visit(t, host.origin);
  const actions = [];
  page.on("response", (r) => {
    if (r.url().endsWith("/go-init")) actions.push([r.request().postDataJSON().action, r.status()]);
  });
  const recover = async (value) => {
    // WebKit can fire load while the builder is still importing its editor.
    // Only a ready draft can have started the folder review being recovered.
    await button("Open project").waitFor();
    assert.equal(await page.locator("#startup").count(), 0);
    const url = new URL(page.url());
    assert.ok(url.origin === host.origin && !url.hash && !(await hasReceipt(page)));
    await page.evaluate(([key, raw]) => sessionStorage.setItem(key, raw), [pending, value]);
    await page.reload();
    await button("I checked the folder").waitFor();
    assert.ok(await hasReceipt(page));
  };
  const dismiss = async () => {
    assert.deepEqual(fs.readdirSync(host.root), []);
    await button("I checked the folder").click();
    assert.ok(!(await hasReceipt(page)));
  };
  await recover("{");
  assert.equal(await button("Check status").count(), 0);
  await shot("receipt-damaged");
  await dismiss();
  assert.deepEqual(actions, []);
  // Well-formed synthetic handles that this isolated host has never issued.
  await recover(JSON.stringify({ id: randomUUID(), session: randomUUID() }));
  await button("Check status").press("Enter");
  await button("I checked the folder").waitFor();
  await size(320);
  await shot("receipt-orphaned");
  await dismiss();
  assert.deepEqual(actions, [
    ["status", 403],
    ["status", 403],
  ]);
});

// Verify the generated TLS listener independently of the console's command receipt.
async function localWorker(f) {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.on("error", reject).listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const settings = {
    ...identity(f.owner),
    PORT: String(port),
    JWT_AUDIENCE: "stock",
    DATABASE_URL: path.join(f.owner, "stock.db"),
  };
  f.save(path.join(f.envDir, "stock.json"), settings);
  const key = fs.readFileSync(settings.TLS_KEY_FILE);
  const cert = fs.readFileSync(settings.TLS_CERT_FILE);
  const check = () =>
    new Promise((resolve) => {
      const req = https.get(
        "https://127.0.0.1:" + port + "/ready",
        { agent: false, key, cert, ca: cert, rejectUnauthorized: true, minVersion: "TLSv1.3" },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.setTimeout(1800, () => req.destroy());
      req.on("error", (error) => resolve(error.code || "timeout"));
    });
  return async (expected) => {
    const until = Date.now() + 15000;
    let result;
    while ((result = await check()) !== expected && Date.now() < until) await wait(150);
    assert.equal(result, expected);
  };
}

test(
  "Go workspace stops the reviewed worker once and resolves a lost stop receipt without replay",
  { skip: enabled.skip || process.env.KP_OPERATIONS_LIVE !== "1", timeout: 480000 },
  async (t) => {
    const f = workspace(t);
    f.run([f.manifest, f.output]);
    const expectWorker = await localWorker(f);
    const app = await open(t, f, f.output);
    const before = await app.project();
    const { page, button, dialog, shot, size } = await visit(t, app.url);
    const commands = [];
    page.on("request", (req) => {
      if (req.url().endsWith("/go-workspace")) commands.push(req.postDataJSON());
    });
    const stop = button("Stop services");
    const prompt = dialog("Stop local services?");
    for (const loseReply of [false, true]) {
      commands.length = 0;
      await button("Choose services").press("Enter");
      const choose = dialog("Choose services");
      await choose.getByRole("checkbox", { name: "stock" }).check();
      assert.equal(await choose.getByRole("checkbox", { name: "billing" }).isChecked(), false);
      await button("Review launch", choose).click();
      await button("Launch services").click();
      await stop.waitFor({ timeout: 180000 });
      const writes = (action) => commands.filter((entry) => entry.action === action);
      assert.equal(writes("apply").length, 1);
      const { id } = writes("apply")[0];
      assert.deepEqual((await app.status(id)).targets, ["stock"]);
      await expectWorker(200);
      if (loseReply) await size(320);
      await stop.press("Enter");
      await prompt.getByText("Stop 1 service · stock", { exact: true }).waitFor();
      assert.ok(!(await prompt.innerText()).includes("billing"));
      f.publicOnly(await prompt.innerText());
      await fits(prompt);
      await shot(loseReply ? "stop-narrow" : "stop");
      await button("Cancel", prompt).click();
      await prompt.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement.textContent.trim() === "Stop services");
      assert.equal(writes("stop").length, 0);
      assert.equal((await app.status(id)).state, "launched");
      await expectWorker(200);
      await stop.click();
      if (loseReply) {
        await page.route("**/go-workspace", async (route) => {
          if (route.request().postDataJSON().action !== "stop") return route.continue();
          const reply = await route.fetch({ maxRetries: 0 });
          assert.equal(reply.status(), 200);
          return route.abort();
        });
      }
      await button("Stop services", prompt).press("Enter");
      if (loseReply) {
        await page.getByText("Outcome unknown", { exact: true }).waitFor();
        assert.equal(await stop.count(), 0);
        await shot("stop-unknown");
        await button("Check status").click();
      }
      await page.getByText("Services stopped", { exact: true }).waitFor();
      await expectWorker("ECONNREFUSED");
      const stops = writes("stop");
      assert.equal(stops.length, 1);
      assert.equal(writes("apply").length, 1);
      assert.ok(stops[0].confirmed === true && stops[0].id === id);
      assert.ok(
        commands.slice(commands.indexOf(stops[0]) + 1).some((r) => r.action === "status" && r.id === id),
      );
      assert.equal((await app.status(id)).state, "stopped");
      assert.equal((await app.project()).revision, before.revision);
      await shot("stopped");
    }
  },
);
