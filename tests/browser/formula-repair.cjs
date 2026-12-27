const test = require("node:test"),
  assert = require("node:assert/strict");
const { review } = require("../../commands/migrateFields");
const { normalizeSpec } = require("../../utils/spec");
function example() {
  const spec = normalizeSpec({
    name: "sale",
    fields: {
      units: { type: "integer", required: true },
      cost: { type: "decimal", precision: 10, scale: 2, required: true },
      total: {
        type: "decimal",
        precision: 14,
        scale: 2,
        computed: { op: "multiply", args: ["units", "cost"], version: 2 },
      },
      adjusted: {
        type: "decimal",
        precision: 14,
        scale: 2,
        computed: { op: "add", args: ["total", "cost"], version: 2 },
      },
      optional: { type: "boolean", default: false },
    },
  });
  const row = {
    saleId: "one",
    version: 1,
    units: 3,
    cost: "19.25",
    total: "22.25",
    adjusted: "41.50",
    metadata: { other: "keep" },
  };
  const events = [];
  const store = {
    records: async () => [{ row, key: "x" }],
    save: async (k, v, set) => Object.assign(row, set),
    audit: async (event) => events.push(event),
  };
  const context = {
    spec: structuredClone(spec),
    target: "sale",
    driver: "sqlite",
    database: "fixture",
    identity: ["local"],
  };
  const run = (approval, formulas = true, values = []) =>
    review(store, context, approval, "operator", values, undefined, formulas);
  return { row, context, events, run };
}
test("reviewed formula-only repair validates dependencies and preserves versioned results", async () => {
  const { row, context, run, events } = example();
  await assert.rejects(run(null, false));
  await assert.rejects(run(null, true, [{ field: "units", value: 4 }]));
  const initial = await run();
  assert.equal(initial.format, "formulas");
  assert.equal(initial.rows.length, 2);
  assert.doesNotMatch(JSON.stringify(initial), /19\.25|keep|units/);
  assert.equal(initial.approval.length, 64);
  assert.equal(row.version, 1);
  row.units = 4;
  await assert.rejects(run(initial.approval), /changed/);
  const fresh = await run();
  assert.equal((await run(fresh.approval)).applied, 1);
  assert.equal(row.total, "77.00");
  assert.equal(row.adjusted, "96.25");
  assert.equal(row.metadata.formulaVersions.total, 2);
  assert.equal(row.metadata.other, "keep");
  assert.equal(row.version, 2);
  assert.equal(Object.hasOwn(row, "optional"), false);
  assert.equal(events.length, 1);
  assert.equal(events[0].correlationId, fresh.approval);
  assert.equal((await run()).changes, 0);
  await assert.rejects(run(fresh.approval), /changed/);
  context.spec.fields.find((f) => f.name === "total").computed.version++;
  const update = await run();
  assert.equal(update.changes, 1);
  assert.equal(update.rows.length, 1);
});
test("protected, unsafe or unversioned inputs cannot be repaired or exposed", async () => {
  for (const mutate of [
    ({ context }) => (context.spec.domain = "iam"),
    ({ context }) => (context.spec.accessRules = [{ owner: "branch" }]),
    ({ context }) => (context.spec.parentField = "projectId"),
    ({ context }) => (context.spec.fields.find((f) => f.name === "units").readPermission = "owner:read"),
    ({ context }) => (context.spec.fields.find((f) => f.name === "total").immutable = true),
    ({ context }) => (context.spec.fields.find((f) => f.name === "total").computed.op = "exec"),
    ({ context }) =>
      (context.spec.fields.find((f) => f.name === "total").computed.args = ["adjusted", "units"]),
    ({ row }) => (row.status = "archived"),
    ({ row }) => (row.cost = "bad private operand"),
    ({ row }) => (row.units = Number.MAX_SAFE_INTEGER + 1),
    ({ row }) => (row.metadata.formulaVersions = { total: 3 }),
    ({ row }) => (row.saleId = " "),
    ({ row }) => (row.version = 0),
  ]) {
    const data = example();
    mutate(data);
    let result;
    try {
      result = await data.run();
    } catch (e) {
      assert.doesNotMatch(e.message, /bad private operand|19\.25/);
      continue;
    }
    assert.equal(result.approval, "");
    assert.ok(result.issues.length);
    assert.doesNotMatch(JSON.stringify(result), /bad private operand|19\.25/);
  }
});

test("formula editing protects locked operands, defaults, targets and previous versions", async () => {
  const { validateBehavior } = await import("../../gui/web/domain.mjs");
  const { patchBehavior, describeBehavior } = require("../../gui/domain-project");
  const mod = {
    name: "sale",
    statuses: [],
    fields: [
      { name: "units", type: "integer" },
      { name: "amount", type: "decimal", arg: "12,2" },
      { name: "total", type: "decimal", arg: "14,2" },
    ],
    behavior: { computed: { total: { op: "multiply", args: ["units", "amount"], version: 2 } } },
  };
  const f = Object.fromEntries(mod.fields.map((x) => [x.name, structuredClone(x)]));
  f.total.computed = mod.behavior.computed.total;
  const read = { name: "sale", statuses: [], fields: structuredClone(mod.fields) };
  describeBehavior({ fields: { ...f, total: { ...f.total, internal: true } } }, read, {
    runtime: "node",
    nodeDatabase: "sqlite",
  });
  assert.ok(read.lockedViews?.includes("formulas"));
  assert.equal(read.behavior?.computed, undefined);
  assert.throws(() => validateBehavior({ ...mod, lockedIndexes: ["amount"] }), /operand|public/i);
  assert.throws(() => validateBehavior({ ...mod, lockedAssignments: ["total"] }), /formula|public/i);
  const next = structuredClone(mod);
  next.behavior.computed.total.op = "add";
  for (const version of [1, 2]) {
    next.behavior.computed.total.version = version;
    assert.throws(() => patchBehavior({ mod, spec: { fields: f } }, next, structuredClone(f)), /version/);
  }
  next.behavior.computed.total.version = 3;
  assert.doesNotThrow(() => patchBehavior({ mod, spec: { fields: f } }, next, structuredClone(f)));
  const stale = example();
  stale.row.metadata.calculations = { total: { version: 9, op: "add" } };
  const prior = await stale.run();
  assert.ok(prior.issues.length);
  assert.equal(prior.approval, "");
});
test("reservation workflow checks actual action-owned paths without treating void as issue", async () => {
  const { validateBehavior } = await import("../../gui/web/domain.mjs");
  const m = {
    name: "sale",
    statuses: ["draft", "approved", "issued", "voided"],
    fields: [{ name: "serial", type: "sequence", numbering: { reserveUntil: "issued", voidOn: "voided" } }],
    behavior: {
      transitions: { draft: ["approved", "voided"], approved: ["issued"], issued: [], voided: [] },
    },
  };
  validateBehavior(m);
  m.behavior.transitions.draft = ["voided"];
  m.behavior.transitions.voided = ["issued"];
  assert.throws(() => validateBehavior(m), /serial.*issued/);
  m.behavior.transitions.draft = ["voided", "approved"];
  m.behavior.actions = ["find", "create"];
  assert.throws(() => validateBehavior(m), /serial.*issued/);
  m.behavior.customActions = {};
  for (const [from, to] of [
    ["draft", "approved"],
    ["approved", "issued"],
    ["draft", "voided"],
  ]) {
    m.behavior.customActions[to] = {
      method: "POST",
      path: to,
      event: to.toUpperCase(),
      permission: "sale:" + to,
      from: [from],
      to: [to],
    };
  }
  validateBehavior(m);
});
