const { generate } = require("./http-scenarios.cjs");
const sampleValue = "synthetic-trace-fact";
const sentinel = "synthetic-excluded-marker";
const hidden =
  /synthetic-trace-fact|synthetic-excluded-marker|userNote|quantity|flagged|privateMemo|facts|expectedPath|JWT_|Bearer|DATABASE_URL|\.db|@/i;
async function tracedProject(t, runtime) {
  const { field } = await import("../../gui/web/design.mjs");
  return generate(t, runtime, "sqlite", (m) => {
    m.fields.push(field("userNote", "string"), field("flagged", "boolean"), field("privateMemo", "secret"));
    const simple = {
      id: "minimum",
      condition: {
        all: [
          { field: "quantity", op: "gt", value: "0" },
          { field: "userNote", op: "eq", value: sampleValue },
          { not: { field: "flagged", op: "present" } },
        ],
      },
    };
    const tier = {
      id: "access",
      match: "first",
      outcomes: ["allow", "deny"],
      condition: { any: ["1", "2"].map((value) => ({ all: [{ field: "quantity", op: "eq", value }] })) },
    };
    const at = "2026-12-15T10:00:00Z";
    m.behavior = {
      workflowPolicy: {
        version: 1,
        rules: [
          simple,
          tier,
          {
            id: "nested",
            condition: {
              all: [
                {
                  any: [
                    { field: "quantity", op: "gt", value: "0" },
                    { not: { all: [{ field: "userNote", op: "eq", value: sentinel }] } },
                  ],
                },
                { field: "flagged", op: "eq", value: "true" },
              ],
            },
          },
          { id: "nextYear", start: "2027-01-01", condition: { field: "quantity", op: "present" } },
        ],
      },
      scenarios: [
        {
          id: "ready",
          rule: "minimum",
          at,
          facts: { quantity: 1, userNote: sampleValue },
          expected: "allow",
          expectedPath: "condition:true",
        },
        { id: "wrong", rule: "minimum", at, facts: { quantity: 1, userNote: sentinel }, expected: "allow" },
        { id: "missing", rule: "minimum", at, facts: { quantity: 1 }, expected: "deny", expectedPath: "unknown" },
        { id: "later", rule: "nextYear", at, facts: { quantity: 1 }, expected: "deny", expectedPath: "inactive" },
        { id: "first", rule: "access", at, facts: { quantity: 1 }, expected: "allow", expectedPath: "case:1" },
        { id: "second", rule: "access", at, facts: { quantity: 2 }, expected: "deny", expectedPath: "case:2" },
        {
          id: "continue",
          rule: "nested",
          at,
          facts: { quantity: 1, flagged: true },
          expected: "allow",
          expectedPath: "condition:true",
        },
        {
          id: "sameOutcome",
          rule: "access",
          at,
          facts: { quantity: 8 },
          expected: "deny",
          expectedPath: "case:2",
        },
      ],
    };
  });
}
const expected = (runtime) => [
  ["ready", "pass", "allow", "condition:true", ["true", "true", "false"]],
  ["wrong", "fail", "deny", "condition:false", ["true", "false", runtime === "go" ? "skipped" : "false"]],
  ["missing", "pass", "deny", "unknown", ["true", "unknown", "false"]],
  ["later", "pass", "deny", "inactive", ["skipped"]],
  ["first", "pass", "allow", "case:1", ["true", "skipped"]],
  ["second", "pass", "deny", "case:2", ["false", "true"]],
  ["continue", "pass", "allow", "condition:true", ["true", runtime === "go" ? "skipped" : "unknown", "true"]],
  ["sameOutcome", "fail", "deny", "unmatched", ["false", "false"]],
];
module.exports = { tracedProject, expected, hidden };
