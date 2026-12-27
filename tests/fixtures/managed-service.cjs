const { randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

// A background compile and a successful listener are distinct outcomes.
// Acknowledge this exact request once and observe its durable job to completion.
module.exports = async function managedService(post, action) {
  const launching = action === "start" || action === "restart";
  assert.ok(launching || action === "stop", "Unsupported managed service action");
  const id = randomUUID();
  const expected = launching ? "Running" : "Stopped";
  const issued = await post("operations", action, { id });
  assert.equal(issued.error, undefined, "Managed service " + action + " was rejected");
  // The host allows up to three minutes for go build, then probes the listener.
  const deadline = Date.now() + (launching ? 210000 : 30000);
  do {
    const state = await post("operations", "status");
    if (state.error !== 409) {
      assert.equal(state.error, undefined, "Read managed service status");
      const job = state.runs.find((item) => item.id === id);
      assert.ok(job, "Missing managed service " + action + " receipt");
      assert.equal(job.kind, action);
      if (job.finished) {
        assert.equal(job.status, "Passed", "Managed service " + action + " did not complete");
        assert.equal(state.server.status, expected);
        if (launching) assert.ok(state.server.origin);
        return state.server.origin;
      }
    }
    await delay(300);
  } while (Date.now() < deadline);
  assert.fail("Timed out waiting for the managed service " + action + " job");
};
