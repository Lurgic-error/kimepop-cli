// Static advice is separate from policy validation. Confirm with generated hosts below.
const assert = require("node:assert/strict");
const test = require("node:test");
const { sample, service } = require("./fixtures/workflow-service.cjs");

const atom = (field, op, value) => ({ field, op, ...(value !== undefined && { value: String(value) }) });
const quantity = (op, value) => atom("quantity", op, value);
const all = (...items) => ({ all: items });
const any = (...items) => ({ any: items });
const not = (item) => ({ not: item });
const rule = (condition, id = "limits") => ({ id, onWrite: true, condition });
const impossible = all(quantity("gte", 5), quantity("lt", 5));

async function facts() {
  const { ruleConflicts } = await import("../gui/web/rule-library.mjs");
  const m = (await sample("go")).modules[0];
  m.fields.push({ name: "place", type: "enum", arg: "home,work" });
  return {
    m,
    check: (...rules) => ruleConflicts(m, rules),
    run: (condition) => ruleConflicts(m, [rule(condition)]),
  };
}

test("rule conflicts identify exact clauses and use strict, inclusive and integer boundaries", async () => {
  const { run } = await facts();
  const diagnosis = run(impossible);
  assert.equal(diagnosis.state, "conflict");
  assert.equal(diagnosis.field, "quantity");
  assert.deepEqual(diagnosis.clauses, [
    { rule: 0, condition: 1 },
    { rule: 0, condition: 2 },
  ]);
  assert.equal(run(all(quantity("gt", 4), quantity("lt", 5))).state, "conflict");
  assert.equal(run(all(quantity("gte", 5), quantity("lte", 5))).state, "clear");
  assert.equal(run(all(quantity("gte", 5), quantity("lte", 5), quantity("ne", 5))).state, "conflict");
  const large = "9007199254740992.00000000000000000001";
  const smaller = "9007199254740992.00000000000000000000";
  const bound = run(all(atom("cost", "gte", large), atom("cost", "lte", smaller)));
  assert.equal(bound.state, "conflict");
  assert.ok(!JSON.stringify(bound).includes("9007199254740992"));
  assert.equal(run(all(atom("cost", "gte", smaller), atom("cost", "lte", large))).state, "clear");
  assert.equal(run(all(atom("cost", "eq", "-0.00"), atom("cost", "ne", "0.0"))).state, "conflict");
  assert.equal(
    run(all(atom("expires", "gt", "2026-12-24"), atom("expires", "lte", "2026-12-24"))).state,
    "conflict",
  );
});

test("rule conflicts preserve OR alternatives, NOT unknowns, presence, enum and boolean comparisons", async () => {
  const { run } = await facts();
  const one = run(any(impossible, quantity("eq", 7)));
  assert.equal(one.state, "partial");
  assert.equal(one.blocked, 1);
  assert.equal(one.total, 2);
  assert.equal(run(not(any(quantity("lt", 5), quantity("gte", 5)))).state, "conflict");
  assert.equal(run(not(impossible)).state, "clear");
  assert.equal(run(all(quantity("absent"), not(quantity("eq", 5)))).state, "conflict");
  assert.equal(run(all(quantity("missing"), quantity("null"))).state, "clear");
  assert.equal(run(all(quantity("null"), quantity("absent"))).state, "conflict");
  assert.equal(run(all(quantity("present"), quantity("missing"))).state, "conflict");
  assert.equal(run(all(atom("place", "eq", "home"), atom("place", "ne", "home"))).state, "conflict");
  assert.equal(run(all(atom("verified", "eq", true), atom("verified", "eq", false))).state, "conflict");
  assert.equal(run(all(atom("evidence", "missing"), atom("evidence", "ne", "text"))).state, "clear");
});

test("rule conflicts handle simultaneous write restrictions, date boundaries and later edits", async () => {
  const { check } = await facts();
  const a = rule(quantity("gte", 5), "lower");
  const b = rule(quantity("lt", 5), "upper");
  assert.equal(check(a).state, "clear");
  const combined = check(a, b);
  assert.equal(combined.state, "conflict");
  assert.deepEqual(combined.clauses, [
    { rule: 0, condition: 1 },
    { rule: 1, condition: 1 },
  ]);
  b.condition.value = "6";
  a.start = "2026-06-01";
  b.end = "2026-06-01";
  assert.equal(check(a, b).state, "clear");
  b.end = "2026-05-31";
  assert.equal(check(a, b).cause, "dates");
  const mixed = rule(any(impossible, quantity("lt", 5)));
  const joint = check(mixed, rule(quantity("gte", 5)));
  assert.equal(joint.state, "conflict");
  assert.deepEqual(joint.clauses, [
    { rule: 0, condition: 3 },
    { rule: 1, condition: 1 },
  ]);
});

test("rule conflicts never copy private input or claim a conclusion for unsupported expressions", async () => {
  const { run, m, check } = await facts();
  m.lockedIndexes = ["evidence"];
  const privateCondition = all(atom("evidence", "eq", "fixtureOnly"), atom("evidence", "ne", "fixtureOnly"));
  const result = run(privateCondition);
  assert.equal(result.state, "incomplete");
  assert.doesNotMatch(JSON.stringify(result), /evidence|fixtureOnly/);
  assert.equal(run(quantity("gte", "")).state, "incomplete");
  assert.equal(run({ ...quantity("gt", 5), calc: "add", withField: "cost" }).state, "limited");
  assert.equal(run({ ...quantity("gt"), compareField: "cost" }).state, "limited");
  assert.equal(run(atom("expires", "afterNow")).state, "limited");
  const pairs = Array.from({ length: 12 }, (_v, i) => any(quantity("eq", i), quantity("ne", i)));
  assert.equal(run(all(...pairs)).state, "limited");
  assert.equal(check({ ...rule(any(impossible)), match: "first", outcomes: ["deny"] }).state, "limited");
  const visible = rule(impossible);
  const original = structuredClone(visible);
  check(visible);
  assert.deepEqual(visible, original);
  m.lockedViews = ["workflow"];
  assert.equal(check(visible).state, "incomplete");
});

const compare = (field, op, compareField) => ({ field, op, compareField });

test("field comparisons consider both directions, negation, nulls and separate alternatives", async () => {
  const { run, check, m } = await facts();
  const high = compare("quantity", "gt", "cost");
  const other = compare("cost", "gte", "quantity");
  const order = all(high, other);
  const original = structuredClone(order);
  const result = run(order);
  assert.equal(result.state, "conflict");
  assert.equal(result.cause, "comparison");
  assert.deepEqual(new Set([result.field, result.peer]), new Set(["quantity", "cost"]));
  assert.deepEqual(result.clauses, [
    { rule: 0, condition: 1 },
    { rule: 0, condition: 2 },
  ]);
  assert.deepEqual(order, original);
  const joint = check(rule(high, "over"), rule(other, "under"));
  assert.equal(joint.state, "conflict");
  assert.deepEqual(joint.clauses, [
    { rule: 0, condition: 1 },
    { rule: 1, condition: 1 },
  ]);
  assert.equal(run(any(order, quantity("eq", 10))).state, "partial");
  assert.equal(run(any(high, other)).state, "limited");
  assert.equal(run(not(any(high, other))).state, "conflict");
  assert.equal(run(all(high, atom("cost", "absent"))).cause, "presence");
  assert.equal(run(all(not(other), quantity("null"))).cause, "presence");
  assert.equal(run(compare("quantity", "ne", "quantity")).state, "conflict");
  assert.equal(run(compare("quantity", "gte", "quantity")).state, "limited");
  const equals = compare("evidence", "eq", "signedRef");
  assert.equal(run(all(equals, atom("signedRef", "missing"))).state, "limited");
  assert.equal(run(all(equals, not(equals))).state, "conflict");
  assert.equal(run(all(high, { ...other, calc: "add", withField: "quantity" })).state, "limited");
  assert.equal(run(all(high, { ...other, field: "@previous.cost" })).state, "limited");
  assert.equal(run(all(...Array.from({ length: 6 }, () => any(high, other)))).state, "limited");
  m.lockedIndexes = ["cost"];
  assert.deepEqual(run(order), { state: "incomplete" });
  assert.deepEqual(run(not(high)), { state: "incomplete" });
});

test("field comparisons agree with the rule evaluator on every ordered pair and its reverse", async () => {
  const { run } = await facts();
  const { evaluateRule } = await import("../templates/core/utils/workflow-policy.mjs");
  const ops = ["lt", "lte", "eq", "ne", "gte", "gt"];
  const at = "2026-01-01T00:00:00Z";
  const examples = [{}, { quantity: null, cost: "0" }, { quantity: 0 }, { quantity: 0, cost: null },
    { quantity: 2, cost: "2.00" }, { quantity: 2, cost: "1.99" }, { quantity: 2, cost: "2.01" }];
  const check = (a, b, types, records) => {
    for (const left of [a, not(a)]) for (const right of [b, not(b)]) {
      const condition = all(left, right);
      const possible = records.some((data) => evaluateRule(rule(condition), types, data, at).allowed);
      assert.equal(run(condition).state, possible ? "limited" : "conflict", JSON.stringify(condition));
    }
  };
  for (const a of ops) for (const b of ops) {
    const left = compare("quantity", a, "cost");
    for (const right of [compare("quantity", b, "cost"), compare("cost", b, "quantity")])
      check(left, right, { quantity: "integer", cost: "decimal" }, examples);
  }
  const before = atom("expires", "beforeNow");
  const after = atom("expires", "afterNow");
  assert.equal(run(all(before, after)).cause, "clock");
  for (const a of [before, after]) for (const b of [before, after])
    check(a, b, { expires: "dateOnly" }, [{}, { expires: null }, { expires: "2025-12-31" },
      { expires: "2026-01-01" }, { expires: "2026-01-02" }]);
});

test("rule conflict proofs agree with synthetic evaluation across all small integer partitions and missing facts", async () => {
  const { run } = await facts();
  const { evaluateRule } = await import("../templates/core/utils/workflow-policy.mjs");
  const values = [{}, { quantity: null }, ...[-3, -2, -1, 0, 1, 2, 3].map((quantity) => ({ quantity }))];
  const leaves = ["eq", "ne", "gt", "gte", "lt", "lte"].flatMap((op) => [-1, 0, 1].map((v) => quantity(op, v)));
  leaves.push(...["present", "missing", "absent", "null"].map((op) => quantity(op)));
  for (const a of leaves)
    for (const b of leaves)
      for (const condition of [all(a, b), all(a, not(b)), not(any(a, b))]) {
        const allowed = values.some(
          (data) => evaluateRule(rule(condition), { quantity: "integer" }, data, "2026-01-01T00:00:00Z").allowed,
        );
        assert.equal(
          run(condition).state === "conflict",
          !allowed,
          "Integer list and evaluator disagree on " + JSON.stringify(condition),
        );
      }
});

for (const runtime of ["node", "go"]) {
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO);
  test(
    runtime + " generated service enforces paired fields and a single command time through reviewed edits",
    { skip, timeout: 300000 },
    async (t) => {
      const { ruleConflicts } = await import("../gui/web/rule-library.mjs");
      const pair = all(compare("quantity", "gte", "cost"), compare("cost", "gt", "quantity"));
      const clock = all(atom("expires", "beforeNow"), atom("expires", "afterNow"));
      const api = await service(t, runtime, (m) => {
        m.fields = m.fields.filter((f) => ["quantity", "cost", "expires"].includes(f.name));
        m.statuses = [];
        m.behavior = { workflowPolicy: { version: 1, rules: [rule(any(pair, clock))] } };
      });
      t.after(() => api.workspace.console.close());
      const check = (m) => ruleConflicts(m, m.behavior.workflowPolicy.rules, runtime + ":");
      const send = (cost, expires) => api.request("owner", "POST", "", { quantity: 5, cost, expires });
      const past = "2000-01-01", future = "2300-01-01";
      const blocked = (res) => assert.ok([400, 409, 422].includes(res.code), "Expected a policy denial");
      const state = api.workspace.read();
      const m = state.design.modules[0];
      blocked(await send("5.00", future));
      blocked(await send("5.01", past));
      assert.equal((await api.request("owner", "GET")).data.length, 0);
      assert.equal(check(m).state, "conflict");
      await api.server.stop();
      const policy = m.behavior.workflowPolicy;
      const alternatives = policy.rules[0].condition.any;
      alternatives[0].all[1].op = "lte";
      alternatives[1].all[1] = not(alternatives[1].all[1]);
      policy.version++;
      policy.migrateFrom = 1;
      const review = await api.workspace.review(state.revision, state.design);
      assert.equal(api.workspace.read().revision, state.revision);
      api.workspace.apply(review.id);
      const saved = api.workspace.read().design;
      assert.equal(check(saved.modules[0]).state, "limited");
      assert.deepEqual(saved.modules[0].behavior.workflowPolicy.rules, policy.rules);
      await api.server.start(saved, "test", new AbortController().signal, []);
      assert.equal((await send("5.00", future)).code, 201);
      blocked(await send("5.01", future));
      assert.equal((await send("5.01", past)).code, 201);
      assert.equal((await api.request("owner", "GET")).data.length, 2);
    },
  );
  test(
    runtime + " generated service preserves viable alternatives and reviewed correction without storing advice",
    { skip, timeout: 300000 },
    async (t) => {
      const { ruleConflicts } = await import("../gui/web/rule-library.mjs");
      const api = await service(t, runtime, (m) => {
        m.fields = [m.fields[0]];
        m.statuses = [];
        m.behavior = { workflowPolicy: { version: 1, rules: [rule(any(impossible, quantity("eq", 7)))] } };
      });
      t.after(() => api.workspace.console.close());
      const check = (m) => ruleConflicts(m, m.behavior.workflowPolicy.rules, runtime + ":");
      const send = (n) => api.request("owner", "POST", "", { quantity: n });
      const state = api.workspace.read(),
        module = state.design.modules[0];
      assert.equal(check(module).state, "partial");
      assert.ok([400, 409, 422].includes((await send(5)).code));
      const good = await send(7);
      assert.equal(good.code, 201);
      await api.server.stop();
      const p = module.behavior.workflowPolicy;
      p.rules[0].condition.any[0].all[1].value = "6";
      p.version = 2;
      p.migrateFrom = 1;
      const review = await api.workspace.review(state.revision, state.design);
      api.workspace.apply(review.id);
      const saved = api.workspace.read().design;
      assert.equal(check(saved.modules[0]).state, "clear");
      assert.deepEqual(saved.modules[0].behavior.workflowPolicy.rules[0], p.rules[0]);
      await api.server.start(saved, "test", new AbortController().signal, []);
      assert.equal((await send(5)).code, 201);
      assert.ok([400, 409, 422].includes((await send(6)).code));
      const reopened = await api.request("owner", "GET", "/" + good.data.claimId);
      assert.equal(reopened.data.quantity, 7);
    },
  );
}
