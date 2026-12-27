const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { review } = require("../../scripts/acceptance/operation-assertions.cjs");

const root = path.resolve(__dirname, "../..");
const operation = { route: "/admin", action: "activity", mode: "read" };
const testFile = "tests/browser/audit.cjs";
const expected = createHash("sha256")
  .update(fs.readFileSync(path.join(root, testFile)))
  .digest("hex");
const header = "route\taction\teffect\ttest\tline\tassertion\tboundary\n";
const row = ["/admin", "activity", "read", testFile, "39", "Check the export", "Local fixture"];
const source = (...rows) => header + rows.map((r) => r.join("\t") + "\n").join("");
const check = (text, responses) => review(root, [operation], [text], responses);

test("match every declared key and effect once and pin the referenced test", () => {
  const result = check(source(row));
  assert.equal(result.summary.declared, 1);
  assert.equal(result.summary.confirmed, null);
  assert.match(result.files["inputs.tsv"], new RegExp(expected));
  assert.throws(() => check(header), /Missing/);
  assert.throws(() => check(source(row, row)), /Duplicate/);
  assert.throws(() => check(source(row.with(2, "write"))), /effect/);
  assert.throws(() => check(source(row.with(1, "logout"))), /Undeclared/);
});

test("block stale or unsafe assertion references and incomplete boundaries", () => {
  for (const file of ["../unrelated", "tests/../../other.cjs", "docs/source.cjs", "/tests/a.cjs"])
    assert.throws(() => check(source(row.with(3, file))), /test path/);
  for (const line of ["", "-1", "3.2", "999999", "0", "1e2", " 39"])
    assert.throws(() => check(source(row.with(4, line))));
  for (const empty of ["", " ", "—", "text\tmore"]) assert.throws(() => check(source(row.with(6, empty))));
});

test("show separate evidence when the cited assertion and editor reply use different workers", () => {
  const first = { test: testFile, included: true };
  const second = { test: "tests/browser/operations.cjs", included: true };
  const request = { route: "/admin", action: "activity", status: 200, stack: ["admin.js:1:1"] };
  const attempt = (worker, event) => ({ ...worker, network: [event] });
  const result = (...trials) => check(source(row), trials).summary;
  assert.equal(result(attempt(first, request)).confirmed, 1);
  assert.equal(result(attempt(second, request)).confirmed, 0);
  const separate = result(attempt(first, { ...request, stack: [] }), attempt(second, request));
  assert.equal(separate.separate, 1);
  assert.equal(separate.confirmed, 0);
  for (const event of [
    { ...request, status: null },
    { ...request, status: "interrupted" },
    { ...request, status: 403 },
    { ...request, route: "/different" },
    { ...request, action: "different" },
    { ...request, stack: [] },
  ])
    assert.equal(result(attempt(first, event)).confirmed, 0);
  assert.equal(result(attempt({ ...first, included: false }, request)).confirmed, 0);
});
