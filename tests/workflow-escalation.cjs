const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { service } = require("./fixtures/workflow-service.cjs");
const { DatabaseSync } = require("node:sqlite");

for (const runtime of ["go", "node"])
  test(
    runtime + " refuses a late decision after restart until an independent escalator acts",
    {
      timeout: 320000,
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
    },
    async (t) => {
      const { request, grant, env, server, design } = await service(t, runtime, (m) => {
        Object.assign(m.behavior.workflowPolicy.guards[1], {
          withinMinutes: 1,
          escalation: "claims:escalate",
        });
      });
      const created = await request("maker", "POST", "", {
        quantity: 2,
        cost: "12.00",
        verified: true,
        evidence: "review-ready",
        signedRef: "signed",
      });
      assert.equal(created.code, 201);
      const id = created.data.claimId;
      const path = "/" + id;
      const change = (actor, status, permissions) =>
        request(actor, "PATCH", path + "/status", { status, reason: "checked" }, permissions);
      assert.equal((await change("maker", "submitted", ["claim:*"])).code, 200);
      const db = new DatabaseSync(env.DATABASE_URL, { readOnly: true });
      t.after(() => db.close());
      const events = () =>
        runtime === "go"
          ? db.prepare("SELECT count(*) AS n FROM kp_audit WHERE id=?").get(id).n
          : db
              .prepare("SELECT count(*) AS n FROM kp_documents WHERE json_extract(payload,'$.entityId')=?")
              .get(id).n;
      assert.equal(events(), 2);
      const due = Date.now() + 61000;
      await server.stop();
      await delay(Math.max(0, due - Date.now()));
      await server.start(design, "late", new AbortController().signal, []);
      const escalated = [...grant, "claims:escalate"];
      assert.equal((await change("reviewer", "approved", grant)).code, 403);
      assert.equal((await change("maker", "approved", escalated)).code, 403);
      assert.equal((await request("reader", "GET", path)).data.version, 2);
      assert.equal(events(), 2);
      const approved = await change("independent", "approved", escalated);
      assert.equal(approved.code, 200);
      assert.equal(approved.data.status, "approved");
      assert.equal(approved.data.version, 3);
      assert.equal(events(), 3);
      assert.ok((await change("reviewer", "approved", escalated)).code >= 400);
      assert.equal(events(), 3);
    },
  );
