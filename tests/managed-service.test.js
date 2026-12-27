const { test } = require("node:test");
const assert = require("node:assert/strict");
const managedService = require("./fixtures/managed-service.cjs");

test("a managed restart waits for its own receipt and returns the new listener", async () => {
  let id;
  const calls = [];
  const post = async (endpoint, action, payload) => {
    assert.equal(endpoint, "operations");
    calls.push(action);
    if (action === "restart") {
      id = payload.id;
      assert.ok(id);
      return {};
    }
    assert.equal(action, "status");
    if (calls.length === 2) return { error: 409 };
    const pending = calls.length === 3;
    return {
      runs: [
        { id: "older", kind: "restart", status: "Passed", finished: 1 },
        { id, kind: "restart", status: pending ? "Running" : "Passed", finished: pending ? null : 2 },
      ],
      server: { status: "Running", origin: pending ? "old" : "new" },
    };
  };
  assert.equal(await managedService(post, "restart"), "new");
  assert.deepEqual(calls, ["restart", "status", "status", "status"]);
});

test("a stale listener never turns a failed or cancelled restart into a pass", async () => {
  for (const status of ["Failed", "Cancelled", "Outcome unknown"]) {
    let id;
    const post = async (_, action, payload) => {
      if (action === "restart") {
        id = payload.id;
        return {};
      }
      return {
        runs: [{ id, kind: "restart", status, finished: 1 }],
        server: { status: "Running", origin: "old" },
      };
    };
    await assert.rejects(managedService(post, "restart"), /restart did not complete/);
  }
});

test("managed start and stop still verify the listener state and reject other commands", async () => {
  for (const kind of ["start", "stop"]) {
    let id;
    const origin = kind === "start" ? "listener" : null;
    const post = async (_, action, payload) => {
      if (action === kind) {
        id = payload.id;
        return {};
      }
      return {
        runs: [{ id, kind, status: "Passed", finished: 1 }],
        server: { status: origin ? "Running" : "Stopped", origin },
      };
    };
    assert.equal(await managedService(post, kind), origin);
  }
  await assert.rejects(managedService(assert.fail, "run"), /Unsupported managed service action/);
});
