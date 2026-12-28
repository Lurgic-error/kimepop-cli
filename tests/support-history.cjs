const assert = require("node:assert/strict");
const test = require("node:test");
const { validate, validateDesignation } = require("../scripts/support-history.cjs");

function history() {
  return {
    format: 1,
    database: "sqlite",
    started: "2027-01-04T00:00:00.000Z",
    finished: "2027-01-04T00:10:00.000Z",
    stages: [0, 1, 2].map((i) => ({
      source: String(i).repeat(64),
      go: { version: "0." + (i + 4) + ".1", cli: "b".repeat(64) },
      node: { version: "3." + i + ".1", cli: "a".repeat(64) },
    })),
    results: ["go", "node"].map((runtime) => ({
      runtime,
      authored: "9".repeat(64),
      steps: [0, 1, 2].map((i) => ({
        source: String(i).repeat(64),
        project: "d".repeat(64),
        authored: "9".repeat(64),
        version: i + 1,
        read: true,
        denied: true,
        conflict: true,
        integrity: true,
        preview: true,
        regenerated: true,
      })),
      restored: true,
    })),
  };
}

test("compatibility requires both runtimes through ordered builds, continuous data and rollback", () => {
  const record = history();
  validate(record);
  for (const corrupt of [
    (r) => r.results.pop(),
    (r) => r.results[0].steps.pop(),
    (r) => (r.stages[1].source = r.stages[0].source),
    (r) => (r.results[0].steps[2].version = 5),
    (r) => (r.results[1].steps[1].source = r.stages[2].source),
    (r) => (r.results[1].steps[1].authored = "c".repeat(64)),
    (r) => (r.results[0].restored = false),
    (r) => (r.results[1].steps[2].denied = false),
    (r) => (r.results[1].steps[1].integrity = false),
    (r) => (r.results[0].steps[0].conflict = false),
    (r) => (r.results[0].steps[1].preview = false),
    (r) => (r.results[1].steps[2].regenerated = false),
    (r) => (r.finished = r.started),
  ]) {
    const copy = structuredClone(record);
    corrupt(copy);
    assert.throws(() => validate(copy));
  }
});

test("development snapshots cannot stand in for a designated release pair", () => {
  const record = history(),
    line = { start: "2027-01-01", go: "0.6", node: "3.2" };
  validateDesignation(record, line);
  for (const change of [{ go: "0.7" }, { node: "3.1" }, { start: "2028-01-01" }])
    assert.throws(() => validateDesignation(record, { ...line, ...change }));
  record.stages[1].go.version = "0.5.0-dev";
  validate(record);
  assert.throws(() => validateDesignation(record, line));
});

test("an upgrade must include each still-supported predecessor as a Go and Node.js pair", () => {
  const line = { start: "2027-01-01", go: "0.6", node: "3.2" };
  const overlapping = [
    { start: "2025-01-02", go: "0.4", node: "3.0" },
    { start: "2026-01-01", go: "0.5", node: "3.1" },
  ];
  validateDesignation(history(), line, overlapping);
  for (const absent of [
    { ...overlapping[0], go: "0.3" },
    { ...overlapping[1], node: "3.0" },
  ]) {
    assert.throws(() => validateDesignation(history(), line, [absent]), /predecessor/);
    validateDesignation(history(), line, [{ ...absent, start: "2025-01-01" }]);
  }
});

test("a compatibility run must finish before the first unsupported day", () => {
  const line = { start: "2027-01-01", go: "0.6", node: "3.2" };
  validateDesignation({ ...history(), finished: "2028-12-31T23:59:59.999Z" }, line);
  assert.throws(() => validateDesignation({ ...history(), finished: "2029-01-01T00:00:00.000Z" }, line));
});

test("invalid calendar days and ambiguous stable versions cannot designate support", () => {
  const line = { start: "2027-01-01", go: "0.6", node: "3.2" };
  assert.throws(() => validateDesignation({ ...history(), finished: "2027-02-31T00:00:00.000Z" }, line));
  for (const runtime of ["go", "node"]) {
    const report = history();
    report.stages[1][runtime].version = "0" + report.stages[1][runtime].version;
    assert.throws(() => validateDesignation(report, line));
  }
});

test("a policy page and a nonempty file cannot authorize a support window", () => {
  const { review } = require("../scripts/check-support.cjs");
  assert.throws(() =>
    review(
      [
        {
          owner: "release team",
          contact: "service desk",
          go: "0.5",
          node: "3.3",
          start: "2027-01-01",
          approval: "docs/SUPPORT-POLICY.md",
          evidence: "docs/SUPPORT-LINES.json",
        },
      ],
      "2027-03-01",
    ),
  );
});

test("replay the recorded development upgrades without designating support", () => {
  for (const record of [
    require("./fixtures/runtime-benchmark/support-history.json"),
    require("./fixtures/runtime-benchmark/support-history-additional.json"),
  ]) {
    validate(record);
    assert.throws(() => validateDesignation(record, { start: "2026-01-01", go: "0.5", node: "3.3" }));
  }
});

test("approval is specific to the named pair and exact evidence bytes", () => {
  const { checkApproval } = require("../scripts/check-support.cjs");
  const pair = {
    owner: "Example",
    contact: "Review team",
    start: "2027-01-01",
    go: "0.6",
    node: "3.2",
    evidence: "docs/example.json",
  };
  const bytes = Buffer.from(JSON.stringify(history()));
  const signed = {
    ...pair,
    decision: "approved",
    sha256: require("node:crypto").createHash("sha256").update(bytes).digest("hex"),
  };
  checkApproval(pair, signed, bytes);
  for (const changed of [
    { owner: "Other" },
    { decision: "pending" },
    { start: "2027-01-02" },
    { go: "0.7" },
    { node: "3.3" },
    { evidence: "docs/elsewhere.json" },
  ])
    assert.throws(() => checkApproval(pair, { ...signed, ...changed }, bytes));
  assert.throws(() => checkApproval(pair, signed, Buffer.concat([bytes, Buffer.from(" ")])));
});

test("the register verifies evidence against all earlier designations, including when replayed later", () => {
  const { review } = require("../scripts/check-support.cjs");
  const previous = {
    owner: "Example",
    contact: "Review team",
    start: "2026-01-01",
    go: "0.5",
    node: "3.1",
    approval: "previous.json",
    evidence: "previous-run.json",
  };
  const current = {
    ...previous,
    start: "2027-01-01",
    go: "0.6",
    node: "3.2",
    approval: "current.json",
    evidence: "current-run.json",
  };
  const files = new Map();
  const record = (pair, report) => {
    const data = Buffer.from(JSON.stringify(report));
    files.set(pair.evidence, data);
    const sha256 = require("node:crypto").createHash("sha256").update(data).digest("hex");
    files.set(pair.approval, JSON.stringify({ ...pair, decision: "approved", sha256 }));
  };
  const first = history();
  first.started = first.started.replace("2027", "2026");
  first.finished = first.finished.replace("2027", "2026");
  first.stages.pop();
  for (const result of first.results) result.steps.pop();
  record(previous, first);
  const next = history();
  record(current, next);
  const replay = () => review([previous, current], "2030-01-01", (file) => files.get(file));
  assert.deepEqual(
    replay().map((p) => p.status),
    ["expired", "expired"],
  );
  next.stages[1].node.version = "3.0.2";
  record(current, next);
  assert.throws(replay, /predecessor/);
  for (const file of [current.approval, current.evidence]) {
    record(current, history());
    files.delete(file);
    assert.throws(replay);
  }
  assert.throws(() => review([previous], "2027-01-01", () => true));
});
