const test = require("node:test");
const assert = require("node:assert/strict");
const { validateWorkflowPolicy } = require("../gui/web/domain.mjs");
const { evaluateRulePath } = require("../templates/core/utils/workflow-policy.mjs");

for (const [type, lower, upper] of [
  ["integer", "100", "100"],
  ["decimal", "9007199254740993.01", "9007199254740993.010"],
  ["dateOnly", "2027-01-01", "2027-01-01"],
  ["timestamp", "2026-12-24T00:00:00Z", "2026-12-24T00:00:00.000Z"],
]) {
  test(type + " decision boundaries agree with the generated workflow", () => {
    const m = { fields: [{ name: "value", type }, { name: "group", type: "string" }] };
    const row = (op, value, group) => ({
      all: [{ field: "value", op, value }, { field: "group", op: "eq", value: group }],
    });
    const rows = [row("lt", lower, "a"), row("gte", upper, "a")];
    const rule = { id: "rate", match: "unique", condition: { any: rows }, outcomes: ["deny", "allow"] };
    const validate = () => validateWorkflowPolicy(m, { version: 1, rules: [rule] }, []);
    const preview = () => evaluateRulePath(rule, { value: type, group: "string" },
      { value: lower, group: "a" }, "2026-12-24T00:00:00Z");
    validate();
    assert.equal(preview().path, "case:2");
    assert.equal(preview().allowed, true);
    rows[0] = row("lte", lower, "a");
    assert.throws(validate, /overlap/);
    assert.equal(preview().path, "ambiguous");
    rows[0] = row("lte", lower, "b");
    validate();
    rows[0] = row("lte", lower, "a");
    rule.match = "first";
    validate();
    assert.equal(preview().path, "case:1");
    assert.equal(preview().allowed, false);
    rows.push(row("eq", lower, "a"));
    rule.outcomes.push("allow");
    assert.throws(validate, /unreachable/);
  });
}
