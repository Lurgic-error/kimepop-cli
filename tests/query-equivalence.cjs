const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs"),
  path = require("node:path");
const dir = path.resolve(__dirname, "../internal/analytics/testdata");
function check(report) {
  assert.equal(report.comparator, "Django");
  assert.equal(report.version, "5.2.20");
  assert.match(report.sqlite, /^3\.\d+\.\d+$/);
  assert.match(report.source, /^[0-9a-f]{64}$/);
  assert.equal(
    report.fixture,
    createHash("sha256")
      .update(fs.readFileSync(path.join(dir, "reports.sql")))
      .digest("hex"),
  );
  assert.equal(report.cases.length, 14);
  assert.deepEqual(
    report.cases.map((c) => c.rows),
    require(path.join(dir, "report-results.json")),
  );
  for (const { nanoseconds } of report.cases) {
    assert.equal(nanoseconds.length, 5);
    assert.ok(nanoseconds.every((n) => Number.isSafeInteger(n) && n > 0));
  }
}
test("scoped ORM benchmark returned every result shared by Go and Node.js", () => {
  const data = require("./fixtures/runtime-benchmark/django-results.json");
  check(data);
  for (const modify of [
    (r) => r.cases.pop(),
    (r) => r.cases[0].rows.reverse(),
    (r) => (r.cases[0].nanoseconds[1] = 0),
    (r) => (r.fixture = ""),
  ]) {
    const copy = structuredClone(data);
    modify(copy);
    assert.throws(() => check(copy));
  }
});
