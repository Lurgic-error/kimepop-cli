const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { scan, indexCases } = require("./behavior-history-scan.cjs");
const { verifyLine } = require("./behavior-history.cjs");

const title = "a failed transfer can be retried";
const summary = "New and existing projects · invalid reference rejected";
const cases = [
  { reference: "01.01", title },
  { reference: "04.01", title },
  { reference: "05.01", title: summary, profile: "go-mysql" },
  { reference: "05.02", title: summary, profile: "node-mysql" },
];

test("only exact outcomes are candidates and a failure recap is not a new observation", () => {
  const bytes = Buffer.from(
    [
      "Error details and private fixture output",
      "✖ " + title + " with a different scope (1ms)",
      "not ok 2 - " + title + " # TODO",
      "\x1b[31m✖ " + title + " (2.5ms)\x1b[39m",
      "✖ " + summary + " (2ms)",
      "✖ failing tests:",
      "✖ " + title + " (2.5ms)",
    ].join("\r\n"),
  );
  const result = scan(bytes, cases);
  assert.deepEqual(result, [
    {
      references: ["01.01", "04.01"],
      status: "failed",
      lines: [4],
      digest: createHash("sha256").update(bytes).digest("hex"),
    },
  ]);
  assert.ok(verifyLine(bytes, title, "failed", { line: 4, digest: result[0].digest }));
});

test("a passing negative case and conflicting retries cannot be promoted to distinct outcomes", () => {
  const log = "ok 1 - " + title + "\n";
  assert.equal(scan(Buffer.from(log), cases)[0].status, "passed");
  const rows = scan(Buffer.from(log + "not ok 1 - " + title), cases);
  assert.equal(rows[0].status, "ambiguous");
  assert.deepEqual(rows[0].lines, [1, 2]);
});

test("summaries require the same database profile and actual check values in both stages", () => {
  function report(observed = 422, runtime = "go") {
    return Buffer.from(
      JSON.stringify(
        {
          runtime,
          engine: "mysql",
          ok: true,
          checks: ["new", "existing"].map((stage) => ({ stage, test: "bad ref", ok: true, observed })),
        },
        null,
        2,
      ),
    );
  }
  assert.deepEqual(scan(report(), cases, "go-mysql")[0].references, ["05.01"]);
  assert.equal(scan(report(), cases, "go-mysql")[0].status, "passed");
  assert.equal(scan(report(200), cases, "go-mysql")[0].status, "unverified");
  assert.equal(scan(report(422, "node"), cases, "go-mysql")[0].status, "unverified");
  assert.equal(scan(Buffer.from("incomplete"), cases, "go-mysql")[0].status, "unverified");
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("the historical gap list separates repeated names and database profiles", () => {
  const rows = indexCases();
  assert.equal(rows.length, 166);
  assert.equal(new Set(rows.map((r) => r.reference)).size, 166);
  assert.equal(new Set(rows.filter((r) => !r.profile).map((r) => r.title)).size, 104);
  assert.equal(rows.filter((r) => r.profile).length, 36);
  assert.equal(new Set(rows.filter((r) => r.profile).map((r) => r.profile)).size, 6);
});

test("a second worker in the same file remains visible after the first worker's recap", () => {
  const second = "second worker";
  const bytes = Buffer.from(
    [
      "✖ " + title + " (20ms)",
      "✖ failing tests:",
      "✖ " + title + " (20ms)",
      "✔ " + second + " (2ms)",
      "✖ " + title + " (10ms)",
      "✖ failing tests:",
      "✖ " + title + " (10ms)",
    ].join("\n"),
  );
  const results = scan(bytes, [...cases, { reference: "10.03", title: second }]);
  assert.deepEqual(
    results.map((r) => [r.status, r.lines]),
    [
      ["ambiguous", [1, 5]],
      ["passed", [4]],
    ],
  );
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("the outstanding index removes only the verified schema comparisons and preserves all profile gaps", () => {
  const { outstandingCases } = require("./behavior-history-scan.cjs");
  const rows = outstandingCases();
  assert.equal(rows.length, 159);
  assert.equal(new Set(rows.map(r => r.title)).size, 105);
  const left = new Set(rows.map(r => r.reference));
  assert.deepEqual(indexCases().filter(r => !left.has(r.reference)).map(r => r.reference),
    ["01.03", "01.04", "01.05", "01.06", "01.07", "06.10", "10.05"]);
  assert.deepEqual(rows.filter(r => r.profile), indexCases().filter(r => r.profile));
});
