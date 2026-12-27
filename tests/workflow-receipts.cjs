const test = require("node:test"),
  assert = require("node:assert/strict");
const { service } = require("./fixtures/workflow-service.cjs");
for (const runtime of ["go", "node"])
  test(
    runtime + " gives a new status receipt on resubmission while rejected decisions leave it unchanged",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      timeout: 180000,
    },
    async (t) => {
      const { request, design, server } = await service(t, runtime, (m) => {
        m.behavior.transitions.returned = ["submitted"];
        m.behavior.workflowPolicy.guards.push({ from: "returned", to: "submitted", required: ["evidence"] });
      });
      const first = await request("author", "POST", "", { quantity: 3, cost: "15.00", evidence: "first" });
      assert.equal(first.code, 201);
      const id = first.data.claimId;
      const path = "/" + id;
      const read = async () => (await request("author", "GET", path)).data;
      const step = async (actor, status, expected) => {
        const reply = await request(actor, "PATCH", path + "/status", { status, reason: "reviewed" });
        assert.equal(reply.code, expected, status);
        const row = await read();
        assert.equal(row.claimId, id);
        return row.metadata.workflow.receipt;
      };
      const initial = await step("author", "submitted", 200);
      assert.match(initial.id, /^[a-f0-9]{64}$/);
      assert.equal(initial.status, "submitted");
      assert.equal(initial.revision, 2);
      assert.deepEqual(await step("author", "approved", 403), initial);
      const returned = await step("reviewer", "returned", 200);
      assert.equal(returned.status, "returned");
      assert.equal((await request("author", "PATCH", path, { evidence: "revised" })).code, 200);
      assert.deepEqual((await read()).metadata.workflow.receipt, returned);
      const next = await step("author", "submitted", 200);
      assert.notEqual(next.id, initial.id);
      assert.equal(next.status, "submitted");
      assert.equal(next.revision, 5);
      await server.stop();
      await server.start(design, "restart", new AbortController().signal, []);
      const stored = await read();
      assert.equal(stored.claimId, id);
      assert.deepEqual(stored.metadata.workflow.receipt, next);
    },
  );
