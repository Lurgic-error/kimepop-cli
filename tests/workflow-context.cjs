const test = require("node:test");
const assert = require("node:assert/strict");
const { bindWorkflow } = require("../templates/core/utils/workflow");
const rule = {
  id: "priorQuantity",
  onWrite: true,
  condition: {
    any: [
      { field: "@command.action", op: "eq", value: "create" },
      {
        all: [
          { field: "@actor.organizationId", op: "eq", value: "north" },
          { field: "@actor.principalType", op: "eq", value: "human" },
          { field: "@previous.status", op: "eq", value: "review" },
          { field: "@input.stock", op: "present" },
          { field: "stock", op: "lte", compareField: "@previous.stock" },
        ],
      },
    ],
  },
};
const policy = { version: 1, rules: [rule] };
test("a rule can use command and principal facts without extending the persisted module fields", async () => {
  const { validateWorkflowPolicy } = await import("../gui/web/domain.mjs");
  const module = {
    name: "product",
    fields: [
      { name: "stock", type: "integer" },
      { name: "secret", type: "string" },
    ],
  };
  validateWorkflowPolicy(module, policy, {});
  for (const field of [
    "@actor.grants",
    "@input.secret",
    "@previous.secret",
    "@input.missing",
    "@actor.unverified",
  ]) {
    const copy = structuredClone(policy);
    copy.rules[0].condition.any[0].field = field;
    assert.throws(() => validateWorkflowPolicy(module, copy, {}), /public|protected/i);
  }
});
test("the server supplies a scoped principal and reads the previous revision without copying facts to storage", () => {
  const apply = bindWorkflow(policy, { stock: "integer" });
  const principal = { id: "one", type: "human", organizationId: "north", grants: [] };
  const previous = { stock: 10, status: "review" };
  apply({ key: "one", principal, changes: { stock: 10 }, set: previous });
  const change = (changes, who = principal) => {
    const set = { stock: changes.stock };
    apply({ key: "one", previous, changes, principal: who, set });
    assert.ok(Object.keys(set).every((key) => !key.startsWith("@")));
  };
  change({ stock: 10 });
  assert.throws(() => change({ stock: 11, "@previous.stock": 25 }), /priorQuantity/);
  assert.throws(
    () => change({ stock: 10, "@actor.organizationId": "north" }, { ...principal, organizationId: "other" }),
    /priorQuantity/,
  );
  assert.throws(() => change({ stock: 9 }, { ...principal, type: "service" }), /priorQuantity/);
  assert.throws(() => change({}), /priorQuantity/);
});

for (const runtime of ["go", "node"]) {
  test(
    runtime + " generated writes enforce the actor, input, operation and prior value together",
    {
      timeout: 180000,
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
    },
    async (t) => {
      const { service } = require("./fixtures/workflow-service.cjs");
      const { request, server } = await service(t, runtime, (mod) => {
        mod.behavior.workflowPolicy.rules.push({
          id: "reduction",
          onWrite: true,
          condition: {
            any: [
              { field: "@command.action", op: "eq", value: "create" },
              {
                all: [
                  { field: "@command.action", op: "eq", value: "update" },
                  { field: "@actor.userId", op: "eq", value: "operator" },
                  { field: "@previous.status", op: "eq", value: "draft" },
                  { field: "@input.quantity", op: "present" },
                  { field: "quantity", op: "lt", compareField: "@previous.quantity" },
                ],
              },
            ],
          },
        });
      });
      const created = await request("author", "POST", "", { quantity: 10, cost: "10.10" });
      assert.equal(created.code, 201);
      const path = "/" + created.data.claimId;
      for (const [id, fields, code] of [
        ["other", { quantity: 9 }, 422],
        ["operator", { quantity: 11 }, 422],
        ["operator", { cost: "15.00" }, 422],
        ["operator", { quantity: 8 }, 200],
      ]) {
        assert.equal((await request(id, "PATCH", path, fields)).code, code, id + " expected " + code);
      }
      const row = (await request("author", "GET", path)).data;
      assert.equal(row.quantity, 8);
      assert.equal(row.version, 2);
      assert.equal(
        Object.keys(row).some((k) => k.startsWith("@")),
        false,
      );
    },
  );
}
