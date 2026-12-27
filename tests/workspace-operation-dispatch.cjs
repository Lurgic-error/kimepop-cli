// Real generated loopback services on independent, disposable SQLite files.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const execFile = require("node:util").promisify(require("node:child_process").execFile);
const { setTimeout: delay } = require("node:timers/promises");
const setup = require("./workspace-fixture.cjs");

const live = process.env.KP_OPERATIONS_LIVE === "1";
async function fixture(t, runtime, iam) {
  const privateHome = fs.mkdtempSync(path.join(os.tmpdir(), "kp-dispatch-"));
  const prior = { ...process.env };
  for (const key of Object.keys(process.env))
    if (/^(?:JWT_|AUTH_|OIDC_|DATABASE_|MONGO_|DB_|APP_ENV|ENVIRONMENT|KIMEPOP_(?!GO$|GUI_TEST_GO$|NODE_CLI$))/.test(key))
      delete process.env[key];
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: privateHome,
    APP_ENV: "development",
    AUTH_MODE: "dev",
    DB_DRIVER: "sqlite",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  });
  if (iam) Object.assign(process.env, {
    AUTH_MODE: "jwt",
    JWT_SECRET: require("node:crypto").randomBytes(48).toString("hex"),
    JWT_ISSUER: "urn:fixture:issuer",
    JWT_AUDIENCE: "urn:fixture:services",
  });
  t.after(() => {
    process.env = prior;
    fs.rmSync(privateHome, { recursive: true, force: true });
  });
  const { read, root, request, pick } = await setup(t, runtime, iam, { iamDatabase: iam ? "sqlite" : undefined });
  const file = path.join(root, "services.json");
  const manifest = fs.readFileSync(file);
  const { services } = JSON.parse(manifest);
  assert.ok(services.every((s) => s.database === "sqlite" && s.runtime === runtime));
  const names = services.map((s) => s.name);
  for (const name of names) {
    const cwd = path.join(root, "services", name);
    const env = { ...process.env, DATABASE_URL: path.join(cwd, "app.db") };
    if (name === "identity") {
      env.KIMEPOP_ACCOUNT_POLICY = JSON.stringify({ sessionLimit: 10 });
      fs.writeFileSync(path.join(cwd, ".env"), "KIMEPOP_ACCOUNT_POLICY=" + env.KIMEPOP_ACCOUNT_POLICY + "\n",
        { mode: 0o600, flag: "wx" });
    }
    const options = { cwd, env, stdio: "pipe", timeout: 60000 };
    if (runtime === "go") {
      await execFile(process.env.KIMEPOP_GO, ["migrate", "create", "initial"], options);
      await execFile(process.env.KIMEPOP_GO, ["migrate", "apply"], options);
    } else await execFile(process.execPath, ["src/db.js", "migrate"], options);
  }
  const action = (verb, data, session) => request("/service", { action: "operations", verb, ...data }, 200, session)
    .catch((cause) => { throw new Error("Workspace " + verb + " failed", { cause }); });
  async function submit(task, selection = names) {
    const { revision } = await read();
    const { id } = await action("plan", { revision, task, selection, environment: "development" });
    return action("commit", { id, revision, confirmed: true, selection });
  }
  async function waitFor(id, predicate = (run) => run.state !== "Running") {
    const end = Date.now() + 90000;
    while (Date.now() < end) {
      const run = await action("status", { id });
      if (predicate(run)) return run;
      if (run.state !== "Running") assert.fail("The batch ended before its first service was dispatched.");
      await delay(50);
    }
    assert.fail("Missing batch status");
  }
  async function run(task, selection) {
    const result = await waitFor((await submit(task, selection)).id);
    assert.equal(result.state, "Passed", JSON.stringify(result.steps.map((s) => [s.name, s.state, s.reason, !!s.receipt])));
    return result;
  }
  async function member(name) {
    const { session } = await request("/service", { revision: (await read()).revision, name });
    const send = (action, payload) => request("/operations", { action, ...payload }, 200, session)
      .catch((cause) => { throw new Error("Member " + action + " failed", { cause }); });
    send.revision = (await request("/project", {}, 200, session)).revision;
    return send;
  }
  return { root, names, file, manifest, action, read, member, submit, run, waitFor, pick };
}

for (const runtime of ["node", "go"])
  test(runtime + " startup rechecks the reviewed service manifest before dispatching the next member", {
    skip: !live || (runtime === "go" && !process.env.KIMEPOP_GO), timeout: 220000,
  }, async (t) => {
    const { names, file, manifest, submit, run, waitFor, action, pick, member, read } = await fixture(t, runtime);
    const { id } = await submit("start");
    await waitFor(id, (batch) => batch.steps[0].receipt && batch.steps[0].state === "Running");
    const updated = JSON.parse(manifest);
    updated.services[1].port += 500;
    fs.writeFileSync(file, JSON.stringify(updated));
    const result = await waitFor(id);
    fs.writeFileSync(file, manifest);
    try {
      assert.equal(result.steps[0].state, "Passed");
      assert.equal(result.state, "Failed");
      assert.equal(result.steps[1].state, "Failed");
      assert.match(result.steps[1].reason, /workspace changed/i);
      assert.equal(result.steps[1].receipt, undefined);
      assert.deepEqual(await action("status", { id }, await pick()), result);
      const status = await (await member(names[1]))("status");
      assert.equal(status.runs.length, 0);
      assert.equal(status.server.status, "Stopped");
      assert.equal(result.revision, (await read()).revision);
    } finally {
      const resumed = await run("start");
      await run("stop");
      const stopped = await run("stop");
      assert.equal(resumed.steps[0].state, "Skipped");
      assert.equal(resumed.steps[0].reason, "Already running");
      assert.ok(stopped.steps.every((s) => s.state === "Skipped" && s.reason === "Already stopped"));
    }
  });

test("a prior start cannot skip a service stopped directly while another member is starting", {
  skip: !live, timeout: 160000,
}, async (t) => {
  const { names, submit, run, waitFor, member } = await fixture(t, "node");
  await run("start", [names[1]]);
  const target = await member(names[1]);
  const before = await target("status");
  const { id } = await submit("start");
  const pending = await waitFor(id, (batch) => batch.steps[0].receipt && batch.steps[0].state === "Running");
  assert.equal(pending.steps[1].skip, "Already running");
  const ticket = await target("reserveOperation", { operation: "stop" });
  await target("stop", {
    id: ticket.id, revision: before.server.revision, version: before.version, prepared: true, confirmed: true,
  });
  const result = await waitFor(id);
  try {
    assert.equal(result.steps[0].state, "Passed");
    assert.equal(result.state, "Failed");
    assert.equal(result.steps[1].state, "Failed");
    assert.match(result.steps[1].reason, /server changed/i);
    assert.equal(result.steps[1].receipt, undefined);
    const after = await target("status");
    assert.equal(after.server.status, "Stopped");
    assert.deepEqual(after.runs.map((run) => run.kind), ["stop", "start"]);
  } finally {
    await run("stop");
  }
});

function addDelayedRequest(root, first) {
  // Keep one real request open so graceful shutdown of the first server has
  // to wait while a different server starts in this host.
  const source = path.join(root, "services", first, "src/app.js");
  const marker = "const app = express();";
  const text = fs.readFileSync(source, "utf8");
  assert.ok(text.includes(marker));
  fs.writeFileSync(source, text.replace(marker, marker + '\n  app.get("/fixture-wait", (_, res) => res.write("waiting"));'));
  return async (started) => {
    const port = started.steps.find((s) => s.name === first).port;
    const held = await fetch("http://127.0.0.1:" + port + "/fixture-wait", { signal: AbortSignal.timeout(15000) });
    assert.equal(held.status, 200);
    return held.body;
  };
}

for (const dependent of [false, true])
  test(dependent
    ? "a slow workspace shutdown cannot leave a newly started consumer without its identity service"
    : "a slow workspace shutdown cannot stop a replacement server launched from the member console", {
    skip: !live, timeout: 180000,
  }, async (t) => {
    const { names, root, submit, run, waitFor, member, action, pick, read } =
      await fixture(t, "node", dependent ? "standalone" : undefined);
    const first = "vendors";
    const last = dependent ? "identity" : "catalog";
    const selection = [first, last];
    assert.ok(selection.every((name) => names.includes(name)));
    const hold = addDelayedRequest(root, first);
    const started = await run("start", selection);
    const target = await member("catalog");
    const before = await target("status");
    const original = (await read()).managed.find((s) => s.name === last);
    const held = await hold(started);
    const { id } = await submit("stop", selection);
    let ticket, competing;
    try {
      const active = await waitFor(id, (batch) => batch.steps[0].receipt && batch.steps[0].state === "Running");
      assert.equal(active.steps[0].name, first);
      const operation = dependent ? "start" : "restart";
      ticket = await target("reserveOperation", { operation });
      await target(operation, {
        id: ticket.id, revision: target.revision, version: before.version, prepared: true, confirmed: true,
      });
      // The concurrency boundary is the new instance taking ownership.
      // Release the held request then, before the ten-second drain deadline.
      // Cold module loading and listener readiness can finish independently.
      const end = Date.now() + 9000;
      do {
        const state = await target("status");
        if (state.server.started !== before.server.started && ["Starting", "Running"].includes(state.server.status)) {
          competing = state.server.started;
          break;
        }
        await delay(50);
      } while (Date.now() < end);
      assert.ok(competing, "A different instance must own the member while the workspace is stopping");
    } finally {
      await held.cancel();
    }
    let replacement;
    const readyBy = Date.now() + 60000;
    do {
      const state = await target("status");
      const outcome = state.runs.find((row) => row.id === ticket.id)?.status;
      if (outcome !== "Running") {
        assert.equal(outcome, "Passed");
        replacement = state.server;
        break;
      }
      await delay(100);
    } while (Date.now() < readyBy);
    assert.equal(replacement?.status, "Running");
    assert.equal(replacement.started, competing, "The same instance must reach readiness");
    assert.notEqual(replacement.started, before.server.started);
    const result = await waitFor(id);
    try {
      assert.equal(result.steps[0].state, "Passed");
      assert.equal(result.state, "Failed");
      assert.equal(result.steps[1].state, "Failed");
      assert.match(result.steps[1].reason, dependent ? /dependent service/i : /server changed/i);
      assert.equal(result.steps[1].receipt, undefined);
      const current = await target("status");
      assert.deepEqual(current.server, replacement);
      const retained = await (await member(last))("status");
      assert.equal(retained.runs.filter((row) => row.kind === "stop").length, 0);
      if (dependent) assert.deepEqual((await read()).managed.find((s) => s.name === last), original);
      assert.deepEqual(await action("status", { id }, await pick()), result);
    } finally {
      await run("stop");
    }
  });
