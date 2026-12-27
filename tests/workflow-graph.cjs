const test = require("node:test");
const assert = require("node:assert/strict");
const { validateBehavior } = require("../gui/web/domain.mjs");
const { sample, service } = require("./fixtures/workflow-service.cjs");

function requireCompletion(m) {
  m.behavior.workflowPolicy.finalStatuses = ["approved"];
}
test("completion paths admit corrections and reject unreachable, trapped or command-blocked statuses", async () => {
  const {
    modules: [claim],
  } = await sample("go");
  requireCompletion(claim);
  const validate = (m) => validateBehavior(m, "go:sqlite");
  validate(claim);
  for (const [change, expect] of [
    [(b) => (b.transitions.submitted = ["approved"]), /unreachable/i],
    [(b) => (b.transitions.returned = []), /no path|dead end/i],
    [(b) => (b.transitions.approved = ["draft"]), /final status/i],
    [(b) => (b.workflowPolicy.finalStatuses = ["approved", "approved"]), /final status/i],
    [(b) => (b.transitions.submitted = ["returned"]), /unreachable/i],
    [(b) => (b.actions = ["find", "create"]), /unreachable/i],
    [(b) => (b.workflowPolicy.guards[0].automatic = true), /supported transition/i],
  ]) {
    const m = structuredClone(claim);
    change(m.behavior);
    assert.throws(() => validate(m), expect);
  }
});
test(
  "a real Go workflow enforces declared destinations after regeneration",
  {
    timeout: 180000,
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GUI_TEST_GO,
  },
  async (t) => {
    const { workspace, request, run, server, design } = await service(t, "go", requireCompletion);
    const m = workspace.read().design.modules[0];
    assert.deepEqual(m.behavior.workflowPolicy.finalStatuses, ["approved"]);
    const { data } = await request("author", "POST", "", { quantity: 3, cost: "12.34", evidence: "sample" });
    await server.stop();
    run("generate");
    await server.start(design, "restart", new AbortController().signal, []);
    const path = "/" + data.claimId + "/status";
    assert.equal((await request("author", "PATCH", path, { status: "approved" })).code, 422);
    assert.equal((await request("author", "PATCH", path, { status: "submitted" })).code, 200);
  },
);
