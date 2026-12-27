const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");

async function open(t, live = false) {
  const previous = process.env;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-workspace-evidence-"));
  const environment = require("../../scripts/verify-gui.cjs").testEnvironment(previous, home);
  if (previous.CFFIXED_USER_HOME) environment.CFFIXED_USER_HOME = previous.CFFIXED_USER_HOME;
  process.env = { ...environment, KIMEPOP_GUI_HOME: home, ...(previous.KP_AXE && { KP_AXE: previous.KP_AXE }) };
  t.after(() => {
    process.env = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const app = await setup(t, "node");
  if (live) {
    const cwd = fs.realpathSync(path.join(app.root, "services/catalog"));
    const key = require("node:crypto").randomBytes(32).toString("hex");
    const values = { DB_DRIVER: "sqlite", DATABASE_URL: path.join(cwd, "app.db"), JWT_SECRET: key,
      AUTH_MODE: "jwt", NODE_ENV: "test", APP_ENV: "development", LOG_LEVEL: "silent" };
    fs.writeFileSync(path.join(cwd, ".env"), Object.entries(values).map(([k,v]) => k + "=" + v).join("\n"), {mode:0o600});
    require("node:child_process").execFileSync(process.execPath, ["src/db.js", "migrate"], {
      cwd, env: { ...environment, ...values }, stdio: "ignore", timeout: 30000,
    });
  }
  const browser = await browserType.launch({ env: environment });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 880 }, reducedMotion: "reduce" });
  if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  page.setDefaultTimeout(12000);
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "workspace-" + name + ".png") });
  };
  const session = await app.pick();
  await page.goto(app.origin + "/?view=workspace&task=operations#project=" + session);
  await button("Task · Validate").waitFor();
  const request = (route, data, status) => app.request(route, data, status, session);
  return { ...app, home, page, button, shot, errors, otherSession: app.read,
    request, read: () => request("/project") };
}

test("workspace log drawer retrieves immutable step timing and retries only the read", { timeout: 80000 }, async (t) => {
  const { page, button, shot, errors } = await open(t);
  const payloads = [];
  let commits = 0;
  let release;
  const delayed = new Promise((resolve) => { release = resolve; });
  await page.route("**/service", async (route) => {
    const data = route.request().postDataJSON();
    if (data?.verb === "commit") commits++;
    if (data?.verb !== "evidence") return route.continue();
    payloads.push(data);
    if (payloads.length === 1) return route.abort("failed");
    if (payloads.length === 3) await delayed;
    await route.continue();
  });
  await page.getByRole("checkbox", {name:"Select catalog",exact:true}).check();
  await button("Task · Validate").click();
  await page.getByRole("option", {name:"Build",exact:true}).click();
  await button("Review build").click();
  await button("Build 1 service").press("Enter");
  const result = page.locator(".ws-current");
  await result.getByText("Passed", { exact: true }).first().waitFor({timeout:30000});
  await result.getByText("Service results", {exact:true}).click();
  const trigger = button("View build log for catalog");
  await shot(await trigger.count() ? "log-step" : "log-step-before");
  assert.equal(await trigger.count(), 1);
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Run log · catalog", exact:true });
  await dialog.getByRole("alert").waitFor();
  await button("Retry lookup").click();
  await dialog.getByText("Finished", { exact: true }).waitFor();
  assert.deepEqual(payloads[0], payloads[1]);
  assert.equal(payloads.length, 2);
  assert.equal(commits, 1);
  assert.equal(await dialog.locator("time[datetime]").count(), 2);
  assert.match(await dialog.innerText(), /Node\.js/);
  assert.doesNotMatch(await dialog.innerText(), /Bearer |JWT_SECRET|portal\.json|\/private\/|http:\/\//);
  for (const [width, colorScheme, forcedColors] of [
    [1440,"light","none"], [768,"light","active"], [320,"dark","none"],
  ]) {
    await page.setViewportSize({width,height:780});
    await page.emulateMedia({ colorScheme, forcedColors, reducedMotion:"reduce" });
    await page.evaluate((w) => { document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"; }, width);
    assert.ok(await dialog.evaluate((el) => [el,...el.querySelectorAll(".body, .ws-steps, button, time")]
      .every((node) => node.scrollWidth <= node.clientWidth + 1)), "Run log fits at " + width);
    if (process.env.KP_AXE && forcedColors === "none") {
      const violations = await dialog.evaluate(async (el) => {
        const result = await window.axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        });
        return result.violations.map((item) => item.id);
      });
      assert.deepEqual(violations, [], "Run log accessibility at " + width);
    }
    await shot("log-" + width);
  }
  await page.keyboard.press("Escape");
  assert.ok(await trigger.evaluate((node) => node === document.activeElement));
  await page.setViewportSize({ width: 1440, height: 880 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "100%"; });
  const evidence = (req) => req.url().endsWith("/service") && req.postDataJSON()?.verb === "evidence";
  await Promise.all([page.waitForRequest(evidence), trigger.press("Enter")]);
  try {
    await dialog.getByText(/Reading the original service receipt/).waitFor();
    await page.keyboard.press("Escape");
    await button("Manage vendors").click();
    const current = page.getByRole("dialog", { name: "Manage vendors" });
    await current.waitFor();
    const ready = page.waitForResponse((res) => evidence(res.request()));
    release();
    assert.equal((await ready).status(), 200);
    assert.equal(await dialog.count(), 0);
    assert.equal(await current.isVisible(), true);
    assert.equal(await current.getByText("Finished", { exact: true }).count(), 0);
    assert.equal(commits, 1);
  } finally {
    release();
  }
  assert.deepEqual(errors, []);
});

test("managed workspace separates process status from a live SQLite failure, recovery and an archived run", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 100000,
}, async (t) => {
  const { page, root, button, request, read, otherSession, shot, errors } = await open(t, true);
  const call = (verb, fields) => request("/service", { action:"operations", verb, ...fields });
  async function run(task) {
    const {revision} = await read();
    const selection = ["catalog"];
    const {id} = await call("plan", {task, revision, selection, environment:"development"});
    await call("commit", {id, revision, selection, confirmed:true});
    for (let i=0;i<160;i++) {
      const state = await call("status", {id});
      if (state.state !== "Running") return state;
      await require("node:timers/promises").setTimeout(125);
    }
    assert.fail("No service receipt");
  }
  const row = page.locator(".ws-roster tbody tr").filter({has:button("Manage catalog")});
  async function observed(state) {
    const current = (await read()).managed.find((entry) => entry.name === "catalog");
    assert.equal(current.status,"Running");
    assert.equal(current.readiness?.state,state);
    assert.deepEqual(Object.keys(current.readiness).sort(),["at","state"]);
    await page.reload();
    await row.getByText("Running",{exact:true}).waitFor();
    await row.getByText("Readiness " + state,{exact:true}).waitFor();
    const stamp = await row.locator("time").getAttribute("datetime");
    assert.equal(Date.parse(stamp),current.readiness.at);
    return current;
  }
  const started = await run("start");
  assert.equal(started.state,"Passed");
  try {
    const first = await observed("passed");
    const separate = (await otherSession()).managed.find((s) => s.name === "catalog");
    assert.equal(separate, undefined);
    const db = require("better-sqlite3")(path.join(root, "services/catalog/app.db"));
    const guard = db.prepare("UPDATE kp_documents SET payload=? WHERE collection='_control' AND record='write'");
    let failed;
    try {
      assert.equal(guard.run("invalid").changes,1);
      failed = await run("health");
      assert.equal(failed.state,"Failed");
      const check = await observed("failed");
      assert.equal(check.port,first.port);
      assert.deepEqual(failed.steps[0].readiness,check.readiness);
      await shot("readiness-failed");
      await button("Manage catalog").press("Enter");
      await page.getByRole("dialog").getByText("Readiness failed", {exact:true}).waitFor();
      await page.keyboard.press("Escape");
    } finally {
      guard.run("1");
      db.close();
    }
    const restored = await run("health");
    assert.equal(restored.state,"Passed");
    const now = await observed("passed");
    assert.equal(now.port,first.port);
    assert.ok(now.readiness.at > failed.steps[0].readiness.at);
    await page.locator(".ws-history .ws-row").filter({hasText:"Failed"}).getByRole("button").press("Enter");
    await button("View health log for catalog").click();
    const record = page.getByRole("dialog",{name:"Run log · catalog",exact:true});
    await record.getByText("Readiness failed",{exact:true}).waitFor();
    const times = await record.locator("time").evaluateAll((items) => items.map((node)=>Date.parse(node.dateTime)));
    assert.ok(times.includes(failed.steps[0].readiness.at));
    assert.ok(!times.includes(now.readiness.at));
    await shot("archived-failure");
    await page.keyboard.press("Escape");
    const note = path.join(root,"services/catalog/revision-note.md");
    fs.writeFileSync(note, "New revision\n");
    try {
      const stale = (await read()).managed.find((s)=>s.name==="catalog");
      assert.equal(stale.changed,true);
      assert.equal(stale.readiness,undefined);
    } finally {
      fs.unlinkSync(note);
    }
  } finally {
    const stopped = await run("stop");
    assert.equal(stopped.state,"Passed");
  }
  const last = (await read()).managed.find((s)=>s.name==="catalog");
  assert.equal(last.status,"Stopped");
  assert.equal(last.readiness,undefined);
  assert.deepEqual(errors, []);
});

test("an earlier project ZIP shows only recovery and dismissal actions", { timeout: 60000 }, async (t) => {
  const { page, button, shot, errors, root, home, request } = await open(t);
  await button("Task · Validate").click();
  await page.getByRole("option", { name: "Export project", exact: true }).click();
  await button("Review export").press("Enter");
  await button("Export 2 services").click();
  await button("Download ZIP").waitFor();
  const { recent } = await request("/service", { action: "operations", verb: "read" });
  const real = fs.realpathSync(root);
  const info = fs.lstatSync(real, { bigint: true });
  const digest = require("../../gui/settings").digest([real, String(info.dev), String(info.ino)]);
  const receipt = path.join(home, "workspace-" + digest, recent[0].id + ".json");
  const old = JSON.parse(fs.readFileSync(receipt));
  delete old.artifact.privacyVersion;
  fs.writeFileSync(receipt, JSON.stringify(old));
  await page.reload();
  await page.getByRole("button", { name: /^View Export project from / }).press("Enter");
  await button("Dismiss export").waitFor();
  await shot(await button("Download ZIP").count() ? "old-zip-before" : "old-zip");
  assert.equal(await button("Download ZIP").count(), 0);
  await page.getByText(/Prepare a new export/).first().waitFor();
  await button("Dismiss export").click();
  await button("Remove private ZIP").press("Enter");
  await page.getByText("Private ZIP removed.", { exact: true }).waitFor();
  assert.ok(!fs.existsSync(receipt.replace(/\.json$/, ".zip")));
  assert.deepEqual(errors, []);
});
