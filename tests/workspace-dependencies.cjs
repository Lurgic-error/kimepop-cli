const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { dependencyReview, sequence } = require("../gui/workspace-operations");
const linked = require("./workspace-links-fixture.cjs");
const setup = require("./workspace-fixture.cjs");

function graph() {
  const edge = (source, target, enabled = true) => ({ source, target, enabled });
  return {
    services: ["ordering", "invoicing", "ledger", "archive", "accounts", "receipts"].map((name) => ({
      name,
      identity: name === "accounts",
    })),
    architecture: {
      integrations: [
        edge("ordering", "invoicing"),
        edge("ordering", "ledger"),
        edge("invoicing", "ledger"),
        edge("invoicing", "archive", false),
        edge("receipts", "invoicing"),
      ],
    },
    managed: [],
  };
}
const running = (...names) => names.map((name) => ({ name, status: "Running" }));
const additions = (result) => result.additions.map((item) => item.name);
const union = (result) => [...result.selection, ...additions(result)];

test("start review traces shared, transitive and IAM owners once and excludes disabled edges", () => {
  const view = graph();
  const input = ["ordering"];
  const result = dependencyReview(view, input, "start");
  assert.deepEqual(input, ["ordering"]);
  assert.deepEqual(result.selection, input);
  assert.deepEqual(additions(result), ["invoicing", "ledger", "accounts"]);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.additions[0].status, "Stopped");
  assert.deepEqual(result.additions[1].reasons, [
    { name: "ordering", identity: false },
    { name: "invoicing", identity: false },
  ]);
  assert.deepEqual(
    result.additions[2].reasons.map((row) => row.name),
    ["ordering", "invoicing", "ledger"],
  );
  assert.ok(result.additions[2].reasons.every((row) => row.identity));
  assert.deepEqual(
    sequence(view, union(result), "start", []).map((item) => item.name),
    ["accounts", "ledger", "invoicing", "ordering"],
  );
  view.managed = running("accounts", "ledger");
  assert.deepEqual(additions(dependencyReview(view, ["receipts"], "start")), ["invoicing"]);
  assert.deepEqual(additions(dependencyReview(view, ["ordering", "invoicing"], "start")), []);
  view.managed = [];
  assert.deepEqual(additions(dependencyReview(view, ["receipts"], "start")), [
    "invoicing",
    "ledger",
    "accounts",
  ]);
});

test("long service chains expand in both directions without recursion or duplicate owners", () => {
  const services = Array.from({ length: 1000 }, (_, index) => ({ name: "svc" + index }));
  const integrations = services
    .slice(1)
    .map(({ name }, index) => ({ source: services[index].name, target: name, enabled: true }));
  const view = { services, architecture: { integrations }, managed: [] };
  const begin = dependencyReview(view, ["svc0"], "start");
  assert.deepEqual(
    additions(begin),
    services.slice(1).map((s) => s.name),
  );
  assert.deepEqual(begin.blockers, []);
  view.managed = services.map(({ name }) => ({ name, status: "Running" }));
  const end = dependencyReview(view, ["svc999"], "stop");
  assert.deepEqual(
    additions(end),
    services.slice(0, -1).map((s) => s.name),
  );
  assert.deepEqual(end.blockers, []);
});

test("shutdown and restart review include all running consumers and block absent restart owners", () => {
  const view = graph();
  view.managed = running("ordering", "invoicing", "ledger", "accounts");
  for (const task of ["stop", "restart"]) {
    const result = dependencyReview(view, ["ledger"], task);
    assert.deepEqual(additions(result), ["ordering", "invoicing"]);
    assert.equal(result.additions[0].status, "Running");
    assert.deepEqual(result.blockers, []);
    assert.deepEqual(
      sequence(view, union(result), task, view.managed)
        .slice(0, 3)
        .map((s) => s.name),
      ["ordering", "invoicing", "ledger"],
    );
    assert.deepEqual(additions(dependencyReview(view, ["ordering"], task)), []);
  }
  view.managed = running("ordering", "invoicing");
  const failed = dependencyReview(view, ["invoicing"], "restart");
  assert.match(failed.blockers.join(" "), /accounts/);
  assert.match(failed.blockers.join(" "), /ledger/);
  assert.deepEqual(additions(failed), ["ordering"]);
  assert.match(dependencyReview(view, ["archive"], "restart").blockers.join(" "), /archive/);
});

test("cycles, transitional states, invalid identities and unknown tasks cannot authorize additions", () => {
  const view = graph();
  view.managed = [
    { name: "ledger", status: "Starting" },
    { name: "accounts", status: "Stopping" },
  ];
  const pending = dependencyReview(view, ["ordering"], "start");
  assert.match(pending.blockers.join(" "), /ledger/);
  assert.match(pending.blockers.join(" "), /accounts/);
  view.managed = [];
  view.architecture.integrations.push({ source: "ledger", target: "ordering", enabled: true });
  assert.match(dependencyReview(view, ["ordering"], "start").blockers.join(" "), /cycle/);
  for (const names of [[], ["ordering", "ordering"], ["missing"]])
    assert.throws(() => dependencyReview(view, names, "start"), /service/);
  for (const task of ["health", "export", "build", "tests", "unknown"])
    assert.throws(() => dependencyReview(view, ["ordering"], task), /task|[Ss]tart/);
});

test("a changed running owner must be restarted before it can satisfy a startup dependency", () => {
  const view = graph();
  view.managed = [
    ...running("accounts", "invoicing", "ordering"),
    { name: "ledger", status: "Running", changed: true },
  ];
  for (const task of ["start", "restart"]) {
    const result = dependencyReview(view, ["invoicing"], task);
    assert.match(result.blockers.join(" "), /Restart ledger/);
  }
  assert.deepEqual(dependencyReview(view, ["ledger"], "restart").blockers, []);
  assert.deepEqual(dependencyReview(view, ["ledger"], "stop").blockers, []);
});

test("a standalone identity owner is suggested once for two generated services and never updated by review", async (t) => {
  const { request, read } = await setup(t, "node", "standalone");
  const call = (verb, fields) => request("/service", { action: "operations", verb, ...fields });
  const before = await read();
  const { revision, selectionScope } = await call("read");
  const row = await call("dependencies", {
    task: "start",
    environment: "development",
    selection: ["catalog", "vendors"],
    revision,
    selectionScope,
  });
  assert.deepEqual(additions(row), ["identity"]);
  assert.deepEqual(row.additions[0].reasons, [
    { name: "catalog", identity: true },
    { name: "vendors", identity: true },
  ]);
  assert.deepEqual(await read(), before);
  assert.equal((await call("read")).recent.length, 0);
});

test("only the current development selection can request a read-only dependency review", async (t) => {
  const { call, root, request } = await linked(t, "node");
  const before = await call("read");
  const { revision, selectionScope } = before;
  const action = {
    task: "start",
    environment: "development",
    selection: ["orders"],
    revision,
    selectionScope,
  };
  const result = await call("dependencies", action);
  assert.deepEqual(additions(result), ["invoicing"]);
  assert.equal(result.selectionScope, selectionScope);
  assert.equal(result.revision, revision);
  assert.ok(result.snapshot);
  assert.deepEqual(result, await call("dependencies", action));
  assert.doesNotMatch(
    JSON.stringify(result),
    /\.env|\.db|port|token|password|secret|\/services\/|JWT|session/i,
  );
  for (const change of [
    { revision: "other" },
    { selectionScope: undefined },
    { selectionScope: "other" },
    { task: "export" },
    { environment: "production" },
    { environment: "testing" },
    { selection: ["other"] },
    { selection: [] },
    { selection: ["orders", "orders"] },
    { confirmed: true },
  ])
    await call("dependencies", { ...action, ...change }, 422);
  assert.deepEqual(await call("read"), before);
  const { session } = await request("/service", { name: "orders", revision });
  for (const credential of ["", session])
    await request("/service", { action: "operations", verb: "dependencies", ...action }, 403, credential);
  const service = path.join(root, "services", "invoicing");
  const previous = path.join(root, "prior-invoicing");
  fs.renameSync(service, previous);
  fs.cpSync(previous, service, { recursive: true });
  assert.equal((await call("read")).revision, revision);
  assert.notEqual((await call("read")).selectionScope, selectionScope);
  await call("dependencies", action, 422);
});

test(
  "generated Node and Go SQLite services require separate execution approval after dependency inclusion",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GO,
    timeout: 390000,
  },
  async (t) => {
    const { call, root, run } = await linked(t);
    // The generated loopback fixture permits dev mode only under Development.
    process.env.APP_ENV = "development";
    process.env.AUTH_MODE = "dev";
    for (const name of ["orders", "invoicing"]) {
      const cwd = path.join(root, "services", name);
      const options = {
        cwd,
        env: { ...process.env, DATABASE_URL: path.join(cwd, "app.db") },
        stdio: "pipe",
        timeout: 60000,
      };
      if (name === "invoicing") {
        execFileSync(process.env.KIMEPOP_GO, ["migrate", "create", "initial"], options);
        execFileSync(process.env.KIMEPOP_GO, ["migrate", "apply"], options);
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], options);
    }
    const { revision, selectionScope } = await call("read");
    const environment = "development";
    const review = async (task, name) => {
      const body = { environment, task, selection: [name], revision, selectionScope };
      await call("plan", body, 422);
      const result = await call("dependencies", body);
      assert.deepEqual(result.blockers, []);
      assert.deepEqual(additions(result), [name === "orders" ? "invoicing" : "orders"]);
      return result;
    };
    const first = await review("start", "orders");
    assert.equal((await call("read")).recent.length, 0);
    const invoke = async (task, result, expected) => {
      const receipt = await run(task, environment, union(result));
      assert.equal(receipt.state, "Passed", receipt.steps.map((s) => [s.name, s.state]).join(" "));
      assert.deepEqual(
        receipt.steps.map((step) => step.operation + " " + step.name),
        expected,
      );
    };
    const start = ["start invoicing", "start orders"];
    const stop = ["stop orders", "stop invoicing"];
    await invoke("start", first, start);
    const now = await call("dependencies", {
      environment,
      task: "start",
      selection: ["orders"],
      revision,
      selectionScope,
    });
    assert.deepEqual(additions(now), []);
    assert.notEqual(now.snapshot, first.snapshot);
    assert.equal((await call("read")).managed.filter((s) => s.status === "Running").length, 2);
    await invoke("restart", await review("restart", "invoicing"), [...stop, ...start]);
    await invoke("stop", await review("stop", "invoicing"), stop);
    const final = await call("read");
    assert.equal(final.recent.length, 3);
    assert.ok(final.managed.every((s) => s.status === "Stopped"));
  },
);