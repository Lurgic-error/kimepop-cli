const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { validateBehavior } = require("../gui/web/domain.mjs");
const { sample, service } = require("./fixtures/workflow-service.cjs");
function commands(m) {
  m.behavior.customActions = {
    submit: {
      method: "PATCH",
      path: "submit",
      from: ["draft"],
      to: ["submitted"],
      event: "SUBMITTED",
      permission: "claim:submit",
      replaySeconds: 120,
      input: { proposal: { type: "string", required: true } },
      set: { evidence: "input.proposal" },
    },
  };
}

test("reject conflicting command paths in both designers", async () => {
  const {
    modules: [m],
  } = await sample("go");
  commands(m);
  validateBehavior(m, "go:sqlite");
  m.behavior.customActions.send = {
    ...m.behavior.customActions.submit,
    event: "SENT",
    permission: "claim:send",
  };
  assert.throws(() => validateBehavior(m, "go:sqlite"), /paths must be unique/i);
});

test(
  "generated command owns its destination across CRUD, bulk, competing requests and regeneration",
  {
    timeout: 240000,
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GUI_TEST_GO,
  },
  async (t) => {
    const { request, env, root, run, server, design } = await service(t, "go", commands);
    const api = JSON.parse(fs.readFileSync(path.join(root, "internal/modules/openapi.json")));
    const route = api.paths["/api/v1/claims/{claimId}/submit"].patch;
    assert.equal(route["x-permission"], "claim:submit");
    assert.equal(route["x-event"], "CLAIM_SUBMITTED");
    assert.equal(route.requestBody.content["application/json"].schema.properties.proposal.type, "string");
    assert.equal(
      route.responses[200].content["application/json"].schema.properties.data.$ref,
      "#/components/schemas/claim",
    );
    const raw = { quantity: 1, cost: "12.50", evidence: "original" };
    const call = (method, suffix, body, permissions) => request("author", method, suffix, body, permissions);
    const created = await call("POST", "", raw);
    assert.equal(created.code, 201);
    const id = created.data.claimId;
    const key = "/" + id;
    const command = key + "/submit";
    const direct = { status: "submitted" };
    for (const [method, suffix, input, code, permissions] of [
      ["PATCH", key, direct, 400],
      ["PATCH", "/bulk", { items: [{ claimId: id, ...direct }] }, 400],
      ["PATCH", key + "/status", direct, 422],
      ["PATCH", command, { proposal: "ungranted" }, 403, ["claim:update"]],
      ["PATCH", command, {}, 400],
      ["PATCH", command, { proposal: { value: "object" } }, 400],
      ["PATCH", command, { proposal: "test", version: 99 }, 409],
    ]) {
      const result = await call(method, suffix, input, permissions);
      assert.equal(result.code, code, method + " " + suffix + " expected " + code + ", got " + result.code);
      assert.deepEqual((await call("GET", key)).data, created.data);
    }
    const results = await Promise.all(
      ["one", "two"].map((proposal) => call("PATCH", command, { version: created.data.version, proposal })),
    );
    assert.deepEqual(results.map((r) => r.code).sort(), [200, 409]);
    const saved = results.find((r) => r.code === 200).data;
    assert.equal(saved.status, "submitted");
    assert.ok(["one", "two"].includes(saved.evidence));
    const count = () =>
      execFileSync(
        "sqlite3",
        [
          "-readonly",
          env.DATABASE_URL,
          "select count(*) from kp_audit where json_extract(event,'$.eventName')='CLAIM_SUBMITTED'",
        ],
        { encoding: "utf8" },
      ).trim();
    assert.equal(count(), "1");
    await server.stop();
    run("generate");
    await server.start(design, "restart", new AbortController().signal, []);
    assert.deepEqual((await call("GET", key)).data, saved);
    assert.equal(count(), "1");
  },
);
