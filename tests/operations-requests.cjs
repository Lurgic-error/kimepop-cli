// Disposable generated SQLite projects and local loopback services only.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");

function project(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-requests-")));
  const previous = process.env;
  process.env = { ...previous, KIMEPOP_GUI_HOME: path.join(dir, "private") };
  t.after(() => {
    process.env = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const root = path.join(dir, "demo");
  const cli = [process.execPath, require.resolve("../bin/cli")];
  execFileSync(cli[0], [...cli.slice(1), "new", "demo", "--db", "sqlite"], { cwd: dir, stdio: "pipe" });
  const { read } = require("../gui/project")(root, cli);
  const stateDir = path.join(process.env.KIMEPOP_GUI_HOME, createHash("sha256").update(root).digest("hex"));
  fs.mkdirSync(stateDir, { mode: 0o700, recursive: true });
  const operations = () =>
    require("../gui/operations")({ root, stateDir, read, cli, env: () => process.env });
  return { root, read, stateDir, operations };
}

// A different process with its own require cache and operations registry.
function peer(t, root, stateDir) {
  const child = spawn(
    process.execPath,
    [
      "-e",
      `
    const [,root,stateDir]=process.argv;
    const cli=[process.execPath,require.resolve("./bin/cli")];
    const {read}=require("./gui/project")(root,cli);
    const service=require("./gui/operations")({root,stateDir,cli,read,env:()=>process.env});
    process.on("message",async data=>{
      try { process.send({result:await service.handle(data)}); }
      catch(error){process.send({error:error.name});}
    });
    process.on("disconnect",()=>service.close());
  `,
      root,
      stateDir,
    ],
    { stdio: ["ignore", "ignore", "inherit", "ipc"] },
  );
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const closed = once(child, "exit");
    if (child.connected) child.disconnect();
    await closed;
  });
  return async (data) => {
    const response = once(child, "message", { signal: AbortSignal.timeout(5000) });
    child.send(data);
    const [message] = await response;
    if (message.error) throw Error(message.error);
    return message.result;
  };
}

test(
  "two operations hosts preserve receipts, serialize stale writers and share the independent worker",
  { timeout: 60000 },
  async (t) => {
    const { root, read, stateDir, operations } = project(t);
    const api = operations(),
      other = peer(t, root, stateDir);
    t.after(() => api.close());
    const own = (d) => api.handle(d),
      status = { action: "status" };
    const revision = read().revision;
    const edit = (version, minutes) => ({
      action: "schedule",
      task: "integrity",
      worker: true,
      id: randomUUID(),
      revision,
      version,
      minutes,
    });
    const initial = await other(status);
    // Simulate a host exiting without its normal release path.
    const lock = path.join(stateDir, "operations.lock");
    execFileSync(
      process.execPath,
      [
        "-e",
        'require("./gui/operation-worker").takeLock(process.argv[1],require("node:crypto").randomUUID())',
        lock,
      ],
      { stdio: "pipe" },
    );
    assert.ok(fs.existsSync(lock));
    const first = edit(initial.version, 71);
    const state = await own(first);
    assert.equal(fs.existsSync(lock), false);
    assert.equal((await other({ action: "lookup", id: first.id })).received, true);
    await assert.rejects(other(edit(initial.version, 72)));
    await other(edit(state.version, 73));
    const fresh = await own(status);
    assert.deepEqual(
      fresh.schedules.map((s) => s.minutes),
      [71, 73],
    );
    const race = await Promise.allSettled([own(edit(fresh.version, 74)), other(edit(fresh.version, 75))]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await other(status)).schedules.length, 3);
    const worker = async (send, enabled) =>
      send({
        action: "worker",
        enabled,
        confirmed: true,
        id: randomUUID(),
        revision,
        version: (await send(status)).version,
      });
    const wait = async (send, key, expected) => {
      for (let i = 0; i < 100; i++) {
        const state = await send(status);
        if (state[key].status === expected) return;
        await delay(100);
      }
      assert.fail(key + " did not become " + expected);
    };
    await worker(own, true);
    try {
      await wait(other, "worker", "Running");
      await assert.rejects(worker(other, true));
    } finally {
      await worker(other, false);
    }
    await wait(own, "worker", "Stopped");
    assert.equal((await own(status)).schedules.length, 3);
  },
);

test(
  "a second process cannot recover a live run or alter a managed server's registry",
  { timeout: 45000 },
  async (t) => {
    const { root, stateDir, read, operations } = project(t);
    Object.assign(process.env, {
      DATABASE_URL: path.join(stateDir, "fixture.db"),
      DB_DRIVER: "sqlite",
      NODE_ENV: "test",
      AUTH_MODE: "dev",
      LOG_LEVEL: "silent",
    });
    execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
    const api = operations();
    t.after(() => api.close());
    const revision = read().revision,
      id = randomUUID();
    await api.handle({ action: "start", revision, id });
    const other = peer(t, root, stateDir);
    const status = { action: "status" };
    try {
      const first = await other(status);
      assert.equal(first.otherHost, true);
      assert.notEqual(first.runs.find((r) => r.id === id).status, "Outcome unknown");
      await assert.rejects(
        other({ action: "notify", events: ["success"], filter: "", revision, id: randomUUID() }),
      );
      for (let i = 0; i < 150 && (await api.handle(status)).current; i++) await delay(100);
      assert.equal((await api.handle(status)).server.status, "Running");
      assert.equal((await other({ action: "lookup", id })).run.status, "Passed");
      assert.equal((await other(status)).otherHost, true);
    } finally {
      await api.close();
    }
    const state = await other({
      action: "notify",
      events: ["success"],
      filter: "",
      revision,
      id: randomUUID(),
    });
    assert.equal(state.otherHost, false);
    assert.equal(state.runs.find((r) => r.id === id).status, "Passed");
    const reopened = operations();
    const ticket = await reopened.handle({ action: "reserveOperation", operation: "schedule" });
    const cancel = () => reopened.handle({ action: "cancelUnreceived", id: ticket.id, confirmed: true });
    await other({ action: "start", revision, id: randomUUID() });
    for (let i = 0; i < 150 && (await other(status)).current; i++) await delay(100);
    assert.equal((await other(status)).server.status, "Running");
    const server = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
    const browser = await chromium.launch();
    try {
      // A second host cannot cancel a ticket while the writer might be
      // committing it. Recheck under its own lease after the writer stops.
      await assert.rejects(cancel());
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(6000);
      const base = "http://127.0.0.1:" + server.address().port + "/";
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      await page.goto(base);
      await button("Open project").click();
      await button("Choose folder…").click();
      await button("Review changes").waitFor();
      await page.goto(base + "?view=server" + new URL(page.url()).hash);
      await page.getByRole("heading", { name: "Operations in use" }).waitFor();
      assert.equal(await button("Stop server").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Start server", exact: true }).count(), 2); // history rows only
      assert.equal(
        await page
          .getByRole("table", { name: "Run history" })
          .getByRole("button", { name: "Start server" })
          .count(),
        2,
      );
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "other-host.png") });
      await button("Start server").press("Enter");
      await page.getByRole("dialog").getByText("Run ID", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await other({ action: "stop", id: randomUUID(), revision, confirmed: true });
      for (let i = 0; i < 150 && (await other(status)).current; i++) await delay(100);
      assert.equal((await cancel()).state, "cancelled");
      await page.reload();
      await page.getByRole("heading", { name: "Local server" }).waitFor();
      await button("Start server").click();
      await page.getByRole("dialog", { name: "Start demo?" }).waitFor();
      await page.keyboard.press("Escape");
    } finally {
      if ((await other(status)).server.status === "Running")
        await other({ action: "stop", id: randomUUID(), revision, confirmed: true });
      await browser.close();
      server.close();
    }
  },
);

test("only issued and still unsent operations can be cancelled, with durable late-arrival rejection", async (t) => {
  const { read, stateDir, operations } = project(t);
  const api = operations();
  t.after(() => api.close());
  const call = (action, data) => api.handle({ action, ...data });
  const reserve = async () => (await call("reserveOperation", { operation: "schedule" })).id;
  const lookup = (id) => call("lookup", { id });
  const cancel = (id) => call("cancelUnreceived", { id, confirmed: true });
  const schedule = (id) => ({
    action: "schedule",
    prepared: true,
    id,
    revision: read().revision,
    task: "health",
    minutes: 42,
  });
  const arbitrary = randomUUID();
  assert.equal((await lookup(arbitrary)).state, "unknown");
  await assert.rejects(cancel(arbitrary));
  await assert.rejects(cancel("../private"));
  const id = await reserve();
  assert.equal((await lookup(id)).state, "unreceived");
  await assert.rejects(call("cancelUnreceived", { id }));
  await assert.rejects(call("notify", { ...schedule(id), action: "notify", events: ["success"] }));
  assert.equal((await cancel(id)).state, "cancelled");
  assert.equal((await cancel(id)).state, "cancelled");
  await assert.rejects(api.handle(schedule(id)), /cancel/i);
  const received = await reserve();
  assert.equal((await api.handle(schedule(received))).schedules.length, 1);
  assert.equal((await cancel(received)).state, "received");
  assert.equal((await api.handle(schedule(received))).schedules.length, 1);
  await api.close();
  const store = path.join(stateDir, "operations.json");
  const saved = JSON.parse(fs.readFileSync(store));
  saved.receipts = []; // Receipts can age out. Absence cannot prove non-delivery.
  const interrupted = { id: randomUUID(), schedule: randomUUID(), kind: "backup", status: "Running" };
  saved.runs = [interrupted];
  fs.writeFileSync(store, JSON.stringify(saved));
  const beforeLookup = fs.readFileSync(store);
  const reopened = operations();
  t.after(() => reopened.close());
  assert.equal((await reopened.handle({ action: "lookup", id })).state, "cancelled");
  assert.equal((await reopened.handle({ action: "lookup", id: received })).state, "unknown");
  assert.equal((await reopened.handle({ action: "lookup", id: interrupted.id })).received, true);
  // Status lookups remain read-only even when the project is busy on another
  // route. Recovery belongs to a normal project operation with the lease.
  assert.deepEqual(fs.readFileSync(store), beforeLookup);
  await assert.rejects(reopened.handle(schedule(id)), /cancel/i);
  await assert.rejects(reopened.handle({ ...schedule(id), prepared: false }), /cancel/i);
  await assert.rejects(reopened.handle(schedule(received)));
  assert.equal((await reopened.handle({ action: "status" })).schedules.length, 1);
  const ticket = await reopened.handle({ action: "reserveOperation", operation: "checkBackup" });
  const reconciling = reopened.handle({
    action: "checkBackup",
    id: ticket.id,
    run: interrupted.id,
    prepared: true,
    revision: read().revision,
  });
  const pending = reopened.handle({ action: "lookup", id: ticket.id });
  const denied = reopened.handle({ action: "cancelUnreceived", id: ticket.id, confirmed: true });
  assert.equal((await pending).state, "pending");
  assert.equal((await denied).state, "pending");
  assert.equal((await reconciling).runs[0].status, "Failed");
  assert.equal((await reopened.handle({ action: "lookup", id: ticket.id })).state, "received");
});

test("cancelling one unsent schedule across two lost replies blocks late delivery without a resend", async (t) => {
  const { root } = project(t);
  const server = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    server.close();
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 840 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(6000);
  const base = "http://127.0.0.1:" + server.address().port + "/";
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  const click = (name) => button(name).click();
  await page.goto(base);
  await click("Open project");
  await click("Choose folder…");
  await button("Review changes").waitFor();
  await page.goto(base + "?view=jobs" + new URL(page.url()).hash);
  let sent,
    submissions = 0,
    cancellations = 0;
  await page.route("**/operations", async (route) => {
    const body = route.request().postDataJSON();
    if (body.action === "schedule") {
      submissions++;
      sent = body;
      return route.abort();
    }
    if (body.action === "cancelUnreceived") {
      cancellations++;
      assert.equal(body.id, sent.id);
      assert.equal((await route.fetch()).status(), 200);
      return route.abort();
    }
    return route.continue();
  });
  await click("Add schedule");
  await page.getByLabel("Interval in minutes").fill("42");
  await click("Save schedule");
  await click("Check status");
  await click("Cancel unsent request");
  await page.getByRole("dialog").getByText(sent.id, { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(cancellations, 0);
  await page.reload();
  await page.setViewportSize({ width: 320, height: 460 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await click("Cancel unsent request");
  const confirm = button("Block delivery");
  await confirm.focus();
  assert.ok(await page.locator("dialog[open]").evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "cancel-unsent.png") });
  const heights = await page
    .locator("dialog[open] footer button")
    .evaluateAll((buttons) => buttons.map((button) => button.offsetHeight));
  assert.equal(heights.length, 2);
  assert.equal(heights[0], heights[1]);
  await confirm.press("Enter");
  await button("Check status").waitFor();
  await page.reload();
  await page.getByText(/The unsent request was cancelled/).waitFor();
  await button("Add schedule").waitFor();
  assert.equal(submissions, 1);
  assert.equal(cancellations, 1);
  await page.unroute("**/operations");
  const outcomes = await page.evaluate(async (body) => {
    const post = (data) =>
      fetch("/operations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
        },
        body: JSON.stringify(data),
      });
    return [(await post(body)).status, (await (await post({ action: "status" })).json()).schedules.length];
  }, sent);
  assert.deepEqual(outcomes, [422, 0]);
});

test("reservation status proves preflight rejection and never infers an outcome after commit begins", async (t) => {
  const { read, operations, stateDir } = project(t);
  let service = operations();
  t.after(() => service.close());
  const call = (data) => service.handle(data);
  const status = (id) => call({ action: "lookup", id });
  const reserve = async (operation) => (await call({ action: "reserveOperation", operation })).id;
  const revision = read().revision;
  const original = await call({ action: "status" });
  const canary = "PRIVATE_FIXTURE_" + randomUUID();
  const cases = [
    { action: "installPackages", confirmed: true, review: canary, revision },
    { action: "installPackages", confirmed: true, review: canary, revision: canary },
    { action: "schedule", task: "integrity", minutes: 37, version: original.version + 1, revision },
  ];
  const rejected = [];
  for (const details of cases) {
    const attempt = { ...details, id: await reserve(details.action), prepared: true };
    await assert.rejects(call(attempt));
    const receipt = await status(attempt.id);
    assert.equal(receipt.state, "rejected");
    assert.equal(receipt.received, true);
    assert.equal(receipt.operation, details.action);
    assert.ok(!JSON.stringify(receipt).includes(canary));
    rejected.push(attempt);
  }
  const registry = path.join(stateDir, "operations.json");
  assert.ok(!fs.readFileSync(registry, "utf8").includes(canary));
  const refused = { ...cases[0], id: await reserve("installPackages"), prepared: true };
  const rename = fs.renameSync;
  const writeFault = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === registry) throw new Error("Fixture storage unavailable");
    return rename(from, to);
  });
  try {
    await assert.rejects(call(refused));
  } finally {
    writeFault.mock.restore();
  }
  assert.equal((await status(refused.id)).state, "unknown");
  assert.equal((await call({ action: "status" })).storageError, true);
  await service.close();
  service = operations();
  assert.equal((await status(refused.id)).state, "unknown");
  for (const attempt of rejected) {
    assert.equal((await status(attempt.id)).state, "rejected");
    assert.equal(
      (await call({ action: "cancelUnreceived", id: attempt.id, confirmed: true })).state,
      "rejected",
    );
    await assert.rejects(call(attempt));
    await assert.rejects(
      call({ action: "schedule", task: "integrity", minutes: 37, id: attempt.id, revision }),
    );
  }
  const legacy = { ...cases[0], id: randomUUID() };
  await assert.rejects(call(legacy));
  assert.equal((await status(legacy.id)).state, "unknown");
  // An error from the commit path is not proof of no side effects.
  const invalid = {
    action: "schedule",
    id: await reserve("schedule"),
    prepared: true,
    task: "invalid",
    minutes: 37,
    revision,
  };
  await assert.rejects(call(invalid));
  assert.equal((await status(invalid.id)).state, "unknown");
  const now = await call({ action: "status" });
  assert.equal(now.version, original.version);
  assert.equal(now.runs.length, 0);
  assert.equal(now.schedules.length, 0);
  const accepted = {
    action: "schedule",
    id: await reserve("schedule"),
    prepared: true,
    task: "integrity",
    minutes: 37,
    revision,
  };
  await call(accepted);
  await assert.rejects(call({ ...accepted, revision: canary }));
  assert.equal((await status(accepted.id)).state, "received");
  assert.equal((await call({ action: "status" })).schedules.length, 1);
});
