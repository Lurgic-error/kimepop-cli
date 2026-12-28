const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { readHistory, verifyLine } = require("./behavior-history.cjs");
const digest = (b) => createHash("sha256").update(b).digest("hex");
const title = "test accepts a synthetic draft";
test("historical results require one exact terminal result, source digest and status", () => {
  const log = Buffer.from("✔ unrelated (1ms)\n✖ " + title + " (587.25ms)\n");
  const failed = { line: 2, digest: digest(log) };
  assert.ok(verifyLine(log, title, "failed", failed));
  assert.throws(() => verifyLine(log, title, "passed", failed));
  assert.throws(() => verifyLine(log, "test accepts", "failed", failed));
  assert.throws(() => verifyLine(log, title, "failed", { ...failed, line: 3 }));
  assert.throws(() => verifyLine(Buffer.from(log.toString() + "changed\n"), title, "failed", failed));
  assert.throws(() => verifyLine(log, title, "unrecognized", failed));
});
// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("historical index separates new observations, identifies paired retries and accounts for all 30 features", () => {
  const body = readFileSync(
    path.resolve(__dirname, "../../docs/evidence/seven/history/behavior-results.tsv"),
    "utf8",
  );
  const items = readHistory(body);
  assert.equal(new Set(items.flatMap((item) => item.features)).size, 30);
  assert.ok(items.filter((item) => item.order === "reconciliation").length >= 8);
  assert.ok(
    items.filter((item) => item.order === "retrospective").every((item) => item.features.includes(24)),
  );
  assert.ok(items.some((item) => item.features.includes(24) && item.order === "retrospective"));
  const row = body.trimEnd().split("\n")[1];
  assert.throws(() => readHistory(body + row + "\n"));
  assert.throws(() => readHistory(body.replace(row, row.replace(/^[^\t]+/, "31"))));
  assert.throws(() => readHistory(body.replace(row, row.replace(/[a-f0-9]{64}/, "x"))));
  assert.throws(() => readHistory(body.replace(row, row.replace(/\t[^\t]+\/[^\t]+\t/, "\t../bad.log\t"))));
});

test("early browser and operations runs are confined to the supplied evidence root", () => {
  const header = "features\tname\torder\tfailed\tline\tsha256\tpassed\tline\tsha256";
  const row = [6, title, "recorded", "early/schema/operations/first", 2, digest("before"),
    "completion/checks.log", 3, digest("after")].join("\t");
  const input = header + "\n" + row;
  assert.equal(readHistory(input)[0].failed.file, "early/schema/operations/first");
  assert.throws(() => readHistory(input.replace("/schema/", "/../")));
  assert.throws(() => readHistory(input.replace("/schema/", "/unrelated/")));
  assert.throws(() => readHistory(input.replace("early/", "unknown/")));
  assert.equal(readHistory(input.replace("schema/operations/first","numbers-tests.txt"))[0].failed.line,2);
});

