const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
const setup = require("./workspace-fixture.cjs");
const go = !!process.env.KIMEPOP_GUI_TEST_GO;

async function fixture(t, runtime, iam) {
  const app = await setup(t, runtime, iam);
  const initial = await app.read();
  const selection = initial.services.map((s) => s.name);
  const action = (verb, fields = {}, status = 200, session) =>
    app.request("/service", { action: "operations", verb, ...fields }, status, session);
  const plan = (task, options = {}, code) =>
    action(
      "plan",
      {
        task,
        revision: initial.revision,
        selection,
        environment: "development",
        ...options,
      },
      code,
    );
  const commit = (review, options = {}, code, session) =>
    action(
      "commit",
      {
        id: review.id,
        revision: review.revision,
        selection: review.selection,
        confirmed: true,
        ...options,
      },
      code,
      session,
    );
  const finish = async (id) => {
    const end = Date.now() + 150000;
    while (Date.now() < end) {
      const result = await action("status", { id });
      if (result.state !== "Running") return result;
      await delay(125);
    }
    assert.fail("Workspace run did not finish");
  };
  return { ...app, initial, selection, action, plan, commit, finish };
}

test("workspace operations sort dependencies and refuse cycles, unknown owners and unavailable prerequisites", () => {
  const { sequence } = require("../gui/workspace-operations");
  const graph = {
    services: [{ name: "api" }, { name: "auth", identity: true }, { name: "books" }],
    architecture: { integrations: [{ source: "api", target: "books", enabled: true }] },
  };
  const all = ["api", "books", "auth"];
  assert.deepEqual(
    sequence(graph, all, "start", []).map((s) => s.name),
    ["auth", "books", "api"],
  );
  const running = all.map((name) => ({ name, status: "Running" }));
  assert.deepEqual(
    sequence(graph, all, "stop", running).map((s) => s.name),
    ["api", "books", "auth"],
  );
  assert.throws(() => sequence(graph, ["auth"], "stop", running), /depends|dependent/i);
  assert.throws(() => sequence(graph, ["api"], "restart", []), /start|running/i);
  assert.throws(() => sequence(graph, ["api"], "start", []), /books|auth/);
  assert.throws(() => sequence(graph, ["api", "api"], "build", []));
  assert.throws(() => sequence(graph, ["gone"], "build", []));
  graph.architecture.integrations.push({ source: "books", target: "api", enabled: true });
  assert.throws(() => sequence(graph, all, "start", []), /cycle/i);
  graph.architecture.integrations.at(-1).enabled = false;
  assert.equal(sequence(graph, ["api"], "restart", running)[0].name, "api");
});

test("workspace run logs require the original source and child receipt and release only typed evidence", async (t) => {
  const home = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-workspace-logs-"));
  const previous = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const { action, plan, commit, finish, request, read, root, pick, initial } = await fixture(t, "node");
  const { id } = await commit(await plan("build", { selection: ["catalog"] }));
  const accepted = await finish(id);
  const { revision } = initial;
  assert.equal(accepted.state, "Passed");
  const { session } = await request("/service", { revision, name: "catalog" });
  const payload = { revision, step: 0, id };
  const receipts = () => request("/operations", { action: "status" }, 200, session);
  const child = (await receipts()).runs.find((run) => run.id === accepted.steps[0].receipt);
  assert.equal(child.kind, "build");
  const lookup = () => action("evidence", payload);
  const expected = {
    id, step: 0, revision, service: "catalog", source: child.revision, operation: "build",
    runtime: "node", state: "Passed", started: child.started, finished: child.finished,
  };
  assert.deepEqual(await lookup(), expected);
  assert.deepEqual(await action("evidence", payload, 200, await pick()), expected);
  for (const extra of [
    { step: -1 }, { step: 1 }, { step: "0" }, { step: null }, { step: 0.5 }, { id: child.id },
    { id: "../other" }, { name: "vendors" }, { revision: "stale" }, { origin: "http://example.invalid" },
    { includeLogs: true }, { receipt: child.id },
  ]) await action("evidence", { ...payload, ...extra }, 422);
  await action("evidence", payload, 403, session);
  const store = fs.readdirSync(home).map((s) => path.join(home, s, "operations.json"))
    .find((file) => fs.existsSync(file) && fs.readFileSync(file, "utf8").includes(child.id));
  const original = fs.readFileSync(store);
  const record = JSON.parse(original);
  const local = record.runs.find((r) => r.id === child.id);
  const marker = "private-log-evidence-marker";
  Object.assign(local, {
    title: marker, message: marker, diagnostic: marker, stdout: marker,
    counts: { passed: 11, failed: 0, skipped: 1, todo: 0, privateNote: marker },
    suiteTotal: 2, suiteFailures: 0, suites: [{ name: marker }], failures: [marker],
  });
  fs.writeFileSync(store, JSON.stringify(record));
  assert.ok((await receipts()).runs.some((r) => r.message === marker));
  const projection = await lookup();
  assert.deepEqual(projection, expected);
  assert.ok(!JSON.stringify(projection).includes(marker));
  for (const patch of [
    { revision: "stale" }, { kind: "tests" }, { status: "Failed" }, { finished: child.started - 1 },
    { id: require("node:crypto").randomUUID() },
  ]) {
    const changed = { ...record, runs: [{ ...local, ...patch }] };
    fs.writeFileSync(store, JSON.stringify(changed));
    const refusal = await action("evidence", payload, 422);
    assert.ok(!refusal.includes(marker));
  }
  fs.writeFileSync(store, original);
  assert.deepEqual(await lookup(), expected);
  assert.equal((await receipts()).runs.filter((r) => r.kind === "build").length, 1);
  const file = path.join(root, "services", "catalog", "evidence-note.md");
  fs.writeFileSync(file, "This is a new source revision.\n");
  const updated = await read();
  await action("evidence", payload, 422);
  await action("evidence", { ...payload, revision: updated.revision }, 422);
  assert.deepEqual((await action("activity", { revision: updated.revision, name: "catalog" })).runs, []);
});

for (const runtime of ["node", "go"])
  test(
    runtime + " workspace reviews exact scope, runs each build once and retains private receipts",
    {
      skip: runtime === "go" && !go,
      timeout: 240000,
    },
    async (t) => {
      const { action, selection, plan, commit, finish, pick, request, initial, root } = await fixture(
        t,
        runtime,
      );
      const { session } = await request("/service", { revision: initial.revision, name: selection[0] });
      await action("read", {}, 403, session);
      const info = await action("read");
      assert.deepEqual(info.recent, []);
      assert.equal(info.revision, initial.revision);
      assert.equal(info.services.length, 2);
      for (const options of [
        { selection: [] },
        { selection: ["unknown"] },
        { selection: [selection[0], selection[0]] },
        { revision: "obsolete" },
        { task: "deploy" },
        { args: ["--unsafe"] },
        { environment: "production" },
        { environment: "staging" },
      ])
        await plan("build", options, 422);
      const review = await plan("build");
      assert.equal(review.state, "Review");
      assert.deepEqual(review.selection, selection);
      assert.equal(review.steps.length, 2);
      const other = await pick();
      await commit(review, {}, 422, other);
      await commit(review, { confirmed: false }, 422);
      await commit(review, { selection: selection.slice(1) }, 422);
      await commit(review, { revision: "different" }, 422);
      assert.equal((await commit(review)).id, review.id);
      await request(
        "/review",
        { task: "workspace", revision: initial.revision, design: { operation: "sync" } },
        409,
      );
      await request(
        "/review",
        { task: "workspace", revision: initial.revision, design: { operation: "sync" } },
        409,
        other,
      );
      await request("/apply", { id: require("node:crypto").randomUUID() }, 409, session);
      assert.equal((await commit(review)).id, review.id);
      const complete = await finish(review.id);
      assert.equal(complete.state, "Passed", JSON.stringify(complete.steps));
      assert.equal(complete.steps.length, 2);
      assert.ok(complete.steps.every((s) => s.state === "Passed" && s.receipt));
      const recovered = await action("status", { id: review.id }, 200, other);
      assert.deepEqual(recovered, complete);
      const recent = await action("read");
      assert.deepEqual(
        recent.recent.map((r) => r.id),
        [review.id],
      );
      assert.ok(!JSON.stringify(recent).includes(session));
      assert.ok(!JSON.stringify(recent).includes(path.dirname(root)));
      const { session: same } = await request("/service", { revision: initial.revision, name: selection[0] });
      assert.equal(same, session);
      const child = await request("/operations", { action: "status" }, 200, session);
      assert.equal(child.runs.filter((r) => r.kind === "build").length, 1);
      assert.ok(child.runs.some((r) => r.id === complete.steps[0].receipt));
      const scope = { name: selection[0], revision: initial.revision };
      const recentActivity = await action("activity", scope);
      assert.deepEqual(recentActivity.runs, [
        { task: "build", state: "Passed", started: child.runs[0].started },
      ]);
      assert.equal(recentActivity.queued, 0);
      assert.equal(recentActivity.unread, child.inbox.filter((x) => !x.read).length);
      assert.ok(!JSON.stringify(recentActivity).includes(session));
      assert.ok(!JSON.stringify(recentActivity).includes(complete.steps[0].receipt));
      for (const change of [
        { name: "missing" },
        { name: "../vendors" },
        { target: "private" },
        { revision: "stale" },
      ])
        await action("activity", { ...scope, ...change }, 422);
      await action("activity", scope, 403, session);
      await action("status", { id: "../other" }, 422);
      await action("status", { id: require("node:crypto").randomUUID() }, 422);
      const stale = await plan("validate");
      fs.writeFileSync(path.join(root, "services", selection[0], "notes.md"), "A new revision\n");
      await commit(stale, {}, 422);
      const unchanged = await request("/operations", { action: "status" }, 200, session);
      assert.equal(unchanged.runs.filter((r) => r.kind === "doctor").length, 0);
    },
  );

test(
  "workspace validates isolated local plans and releases no provider secrets",
  { timeout: 160000 },
  async (t) => {
    const { action, plan, selection, finish, commit, root } = await fixture(t, "node", "standalone");
    const disabled = await plan("start", { environment: "testing" }, 422);
    assert.match(disabled, /environment|local|development/i);
    const review = await plan("start");
    assert.equal(review.steps[0].name, "identity");
    assert.equal(review.steps.length, selection.length);
    assert.ok(review.steps.every((step) => step.portMode === "automatic"));
    fs.writeFileSync(
      path.join(root, "services", selection[0], ".env"),
      "JWT_SECRET=mock-private-for-guard\n",
      { mode: 0o600 },
    );
    await commit(review, {}, 422);
    const check = await plan("validate", { selection: ["identity"], environment: "testing" });
    await commit(check);
    const done = await finish(check.id);
    assert.equal(done.state, "Passed");
    assert.doesNotMatch(JSON.stringify(await action("read")), /mock-private|JWT_SECRET|DATABASE_URL|Digest/i);
  },
);

test("environment selections stay separate, private, revision-bound and idempotent", async (t) => {
  const { action, initial, pick, selection, read, plan } = await fixture(t, "node");
  const info = await action("read");
  assert.deepEqual(Object.keys(info.profiles), ["development", "testing", "staging", "production"]);
  const change = {
    id: require("node:crypto").randomUUID(),
    environment: "testing",
    revision: initial.revision,
    selection: [selection[1]],
    version: info.profiles.testing.version,
    confirmed: true,
  };
  for (const patch of [
    { confirmed: false },
    { version: "unchanged" },
    { environment: "ambiguous" },
    { credentials: "forbidden" },
    { selection: ["unknown"] },
    { revision: "stale" },
  ])
    await action("profile", { ...change, ...patch }, 422);
  const saved = await action("profile", change);
  assert.deepEqual(saved.selection, change.selection);
  assert.deepEqual(await action("profile", change), saved);
  await action("profile", { ...change, id: require("node:crypto").randomUUID() }, 422);
  await action("profile", { ...change, selection }, 422);
  const reopened = await action("read", {}, 200, await pick());
  assert.deepEqual(reopened.profiles.testing, saved);
  for (const env of ["development", "staging", "production"])
    assert.deepEqual(reopened.profiles[env], info.profiles[env]);
  assert.equal((await read()).revision, initial.revision);
  await plan("integration", { environment: "testing", selection: change.selection });
  await plan("integration", { environment: "production" }, 422);
});

test("an unused workspace reservation can be revoked and production configurations block local starts", async (t) => {
  const { action, initial, selection, root, plan, commit, request, pick } = await fixture(t, "node");
  const preview = await plan("build");
  assert.equal((await action("status", { id: preview.id })).state, "Unreceived");
  await action("cancel", { id: preview.id, confirmed: false }, 422);
  await action("cancel", { id: preview.id, confirmed: true }, 422, await pick());
  const cancelled = await action("cancel", { id: preview.id, confirmed: true });
  assert.equal(cancelled.state, "Cancelled");
  assert.equal((await commit(preview)).state, "Cancelled");
  for (const name of selection) {
    const { session } = await request("/service", { name, revision: initial.revision });
    const state = await request("/operations", { action: "status" }, 200, session);
    assert.equal(state.runs.length, 0);
  }
  const config = path.join(root, "services", selection[0], ".env");
  fs.writeFileSync(config, "APP_ENV=production\n", { mode: 0o600 });
  await plan("start", {}, 422);
  fs.writeFileSync(config, "NODE_ENV=staging\n", { mode: 0o600 });
  await plan("restart", {}, 422);
  fs.writeFileSync(config, "DATABASE_URL=postgres://example.invalid/not-a-target\n", { mode: 0o600 });
  await plan("start", {}, 422);
});

test("a host interruption after child completion reconciles the saved receipt without executing it twice", async (t) => {
  const home = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-resume-workspace-"));
  const original = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = home;
  t.after(() => {
    if (original === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = original;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const { action, selection, initial, plan, commit, finish, pick, request } = await fixture(t, "node");
  const review = await plan("build", { selection: [selection[0]] });
  const accepted = await commit(review);
  const result = await finish(accepted.id);
  assert.equal(result.state, "Passed");
  const dir = path.join(
    home,
    fs.readdirSync(home).find((s) => s.startsWith("workspace-")),
  );
  const file = path.join(dir, accepted.id + ".json");
  const active = path.join(dir, "active");
  // Reproduce a crash after the child's durable completion and before the
  // parent checkpoint. Keep the real, completed member receipt intact.
  const interrupted = {
    ...result,
    state: "Running",
    finished: undefined,
    steps: [{ ...result.steps[0], state: "Running", finished: undefined }],
  };
  fs.writeFileSync(file, JSON.stringify(interrupted));
  fs.writeFileSync(active, JSON.stringify({ id: accepted.id, pid: process.pid }), {
    flag: "wx",
    mode: 0o600,
  });
  const renewed = await pick();
  assert.equal((await action("read", {}, 200, renewed)).recent[0].state, "Outcome unknown");
  const restored = await action("status", { id: accepted.id }, 200, renewed);
  assert.equal(restored.state, "Passed");
  assert.equal(restored.steps[0].receipt, result.steps[0].receipt);
  assert.equal(fs.existsSync(active), false);
  const { session } = await request(
    "/service",
    { revision: initial.revision, name: selection[0] },
    200,
    renewed,
  );
  const child = await request("/operations", { action: "status" }, 200, session);
  assert.equal(child.runs.filter((r) => r.kind === "build").length, 1);
  const missing = {
    ...interrupted,
    steps: [{ ...interrupted.steps[0], receipt: require("node:crypto").randomUUID() }],
  };
  fs.writeFileSync(file, JSON.stringify(missing));
  fs.writeFileSync(active, JSON.stringify({ id: accepted.id, pid: process.pid }), {
    flag: "wx",
    mode: 0o600,
  });
  assert.equal((await action("status", { id: accepted.id }, 200, renewed)).state, "Outcome unknown");
  assert.equal(fs.existsSync(active), true);
});
