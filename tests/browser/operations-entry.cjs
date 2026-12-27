// Trusted workspace entry, local process ownership and return paths.
// The peer holds the same real project lease as a managed service without
// launching user code. Actual start/stop is covered by operations-requests.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");

async function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-ops-entry-"));
  const previous = process.env;
  process.env = { ...previous, KIMEPOP_GUI_HOME: home };
  t.after(() => {
    process.env = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const { origin, root, pick } = await setup(t, "node");
  const folder = fs.realpathSync(path.join(root, "services", "vendors"));
  const state = path.join(home, createHash("sha256").update(folder).digest("hex"));
  fs.mkdirSync(state, { mode: 0o700 });
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  page.setDefaultTimeout(8000);
  const button = (name, base = page) => base.getByRole("button", { name, exact: true });
  const capture = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
    assert.deepEqual(errors, []);
    assert.equal(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth > innerWidth ||
          document.querySelector("#editor").scrollWidth > document.querySelector("#editor").clientWidth + 1,
      ),
      false,
    );
  };
  const open = async () => {
    await button("Open vendors").press("Enter");
    await button("Check setup").waitFor();
  };
  await page.goto(origin + "/?view=workspace#project=" + (await pick()));
  await page.getByLabel("Find services").fill("supplier");
  await open();
  return { button, page, state, folder, capture, open };
}

test("member detail distinguishes this folder from the workspace and returns to the matched service", async (t) => {
  const { page, button, folder, capture } = await fixture(t);
  await button("View service vendors").press("Enter");
  await button("Configure service").waitFor();
  await capture("member-services-1440");
  assert.equal(await button("All services").count(), 1);
  assert.equal(await button("View service catalog").count(), 0);
  await button("Project services").press("Enter");
  await page.waitForURL(/view=service-list/);
  await button("View service vendors").waitFor();
  assert.match(await button("View service vendors").innerText(), /Current service/);
  assert.equal(await button("View service catalog").count(), 1);
  assert.doesNotMatch(await button("View service catalog").innerText(), /Current service/);
  await capture("member-workspace-list-1440");
  await button("All services").click();
  await button("Open vendors").waitFor();
  assert.equal(await page.getByLabel("Find services").inputValue(), "supplier");
  assert.ok(await button("Open vendors").evaluate((el) => el === document.activeElement));

  // Picking the same folder directly grants no access to its parent directory.
  const direct = await require("../../gui/server")({ port: "0", chooseFolder: async () => folder });
  t.after(() => direct.close());
  const origin = "http://127.0.0.1:" + direct.address().port;
  const selected = await page.request.post(origin + "/choose", { headers: { Origin: origin }, data: {} });
  assert.equal(selected.status(), 200);
  const { session } = await selected.json();
  await page.goto(origin + "/?view=service-list#project=" + session);
  await button("View service vendors").waitFor();
  assert.equal(await button("View service catalog").count(), 0);
  assert.equal(await button("Open workspace").count(), 0);
  assert.equal(await button("All services").count(), 0);
  const listing = await page.request.post(origin + "/service", {
    headers: { Origin: origin, "X-Kimepop-Session": session },
    data: { action: "directory", name: "vendors", member: session },
  });
  assert.equal(listing.status(), 403);
  await capture("member-folder-list-1440");
});

test("Overview describes actual run history and explains managed port assignment", async (t) => {
  const { page, button, capture } = await fixture(t);
  await button("Manage project").click();
  const hub = page.locator("#module");
  await button("Environment", hub).waitFor();
  await capture("project-settings-1440");
  assert.doesNotMatch(await hub.innerText(), /ports|its logs/i);
  assert.match(await button("Server", hub).innerText(), /run history/i);
  await button("Environment", hub).click();
  const port = page.getByLabel("Port", { exact: true });
  await port.waitFor();
  assert.match(await hub.innerText(), /temporary port/i);
  const id = await port.getAttribute("aria-describedby");
  assert.ok(id);
  assert.match(await page.locator("#" + id).innerText(), /temporary port/i);
  await page.setViewportSize({ width: 320, height: 510 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await page.locator("#" + id).scrollIntoViewIfNeeded();
  await capture("managed-port-320");
  const hint = await page.locator("#" + id).boundingBox();
  const input = await port.boundingBox();
  assert.ok(hint.y + hint.height <= input.y && input.y - hint.y - hint.height < 96);
});

test("a peer's operations lease is visible from setup and workspace and clears after release", async (t) => {
  const { page, button, state, capture, open } = await fixture(t);
  const lock = path.join(state, "operations.lock");
  const peer = spawn(
    process.execPath,
    [
      "-e",
      `
    const lock=process.argv[1];
    const fs=require("node:fs");
    const token=require("node:crypto").randomUUID();
    const worker=require("./gui/operation-worker");
    worker.takeLock(lock,token);
    process.on("disconnect",()=>{ if(worker.ownerOf(lock)?.token===token)fs.unlinkSync(lock); });
    process.send("ready");
  `,
      lock,
    ],
    { stdio: ["ignore", "ignore", "inherit", "ipc"] },
  );
  async function release() {
    if (!peer.connected) return;
    const closed = once(peer, "exit");
    peer.disconnect();
    await closed;
  }
  try {
    await once(peer, "message", { signal: AbortSignal.timeout(5000) });
    await button("Check setup").click();
    const row = page.locator('[data-return-key="setup-server"]');
    await row.waitFor();
    await capture("other-console-setup-1440");
    assert.match(await row.innerText(), /Other console/);
    assert.equal(await row.locator("button").getAttribute("aria-current"), "step");
    await button("Open server").press("Enter");
    await page.getByRole("heading", { name: "Operations in use" }).waitFor();
    assert.equal(await button("Start server").count(), 0);
    await button("All services").click();
    const badge = page
      .locator(".service-row")
      .filter({ has: button("Open vendors") })
      .locator(".member-state");
    await badge.waitFor();
    assert.equal(await badge.innerText(), "Other console");
    await page.setViewportSize({ width: 768, height: 880 });
    await page.emulateMedia({ colorScheme: "dark" });
    await capture("other-console-workspace-768");
    await open();
    await button("Check setup").click();
    await row.getByText("Other console").waitFor();
    await release();
    await button("Refresh status").click();
    await row.getByText("Stopped").waitFor();
    await row.locator("button").click();
    await page.getByRole("heading", { name: "Local server" }).waitFor();
    await capture("available-server-768");
    await button("Project navigation").press("Enter");
    await button("All services").click();
    await badge.waitFor();
    assert.equal(await badge.innerText(), "Stopped");
  } finally {
    await release();
  }
});
