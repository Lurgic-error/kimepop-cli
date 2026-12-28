// Locate possible additional evidence for K22.02. This reader cannot certify a pair.
// Input is a local list of log paths. Output never contains raw log text or paths.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { parseResult, readHistory, verifyLine } = require("./behavior-history.cjs");
const { summaryChecks } = require("./behavior-current.cjs");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const profileFile = /^(go|node)-(postgres|mysql|mongodb)\.json$/;

function indexCases() {
  const folder = path.resolve(__dirname, "../../docs/evidence/seven/history-current");
  const table = (file) =>
    fs
      .readFileSync(path.join(folder, file), "utf8")
      .trimEnd()
      .split("\n")
      .slice(1)
      .map((line) => line.split("\t"));
  const remaining = table("cases.tsv").filter((row) => row[4] === "—");
  const gaps = table("unpaired.tsv");
  assert.equal(gaps.length, remaining.length);
  return gaps.map(([reference, title, source, reason, , , , , , report], i) => {
    const [id, suite, name, test] = remaining[i];
    assert.deepEqual([reference, title, source], [id, name, test]);
    if (reason !== "aggregate label") return { reference, title };
    const file = path.basename(report);
    assert.match(file, profileFile);
    const profile = file.slice(0, -5);
    assert.ok(suite.endsWith(" · " + profile));
    return { reference, title, profile };
  });
}

// Preserve the original search for reproducibility. Narrow a new search only
// after matching both receipts and every affected baseline reference.
function outstandingCases() {
  const folder = path.resolve(__dirname, "../../docs/evidence/remaining");
  const cases = indexCases();
  const pairs = readHistory(fs.readFileSync(path.join(folder, "schema-replays.tsv"), "utf8"));
  const closed = new Set();
  for (const pair of pairs) {
    assert.equal(pair.order, "retrospective");
    const matches = cases.filter(row => !row.profile && row.title === pair.name);
    assert.deepEqual(matches.map(row => Number(row.reference.split(".")[0])), pair.features);
    for (const [status, file] of [["failed", "schema-earlier.txt"], ["passed", "schema-current.txt"]]) {
      assert.equal(pair[status].file, "repo/docs/evidence/remaining/" + file);
      verifyLine(fs.readFileSync(path.join(folder, file)), pair.name, status, pair[status]);
    }
    for (const row of matches) closed.add(row.reference);
  }
  const remaining = cases.filter(row => !closed.has(row.reference));
  const published = fs.readFileSync(path.join(folder, "outstanding.tsv"), "utf8")
    .trimEnd().split("\n").slice(1).map(line => line.split("\t"));
  assert.deepEqual(published.map(([ref, , title]) => [ref, title]),
    remaining.map(row => [row.reference, row.title]));
  return remaining;
}

function scan(bytes, cases, profile) {
  const text = bytes.toString("utf8");
  const sha = digest(bytes);
  if (profile) {
    return cases
      .filter((row) => row.profile === profile)
      .map(({ reference, title }) => {
        const row = { references: [reference], digest: sha };
        try {
          const { lines } = summaryChecks(text, profile, title);
          return { ...row, status: "passed", lines };
        } catch {
          // A failed worker, missing check or malformed file cannot establish a
          // specific failed assertion. All require manual review of the source.
          return { ...row, status: "unverified", lines: [] };
        }
      });
  }
  const titles = new Map();
  for (const row of cases) {
    if (row.profile) continue;
    if (!titles.has(row.title)) titles.set(row.title, []);
    titles.get(row.title).push(row.reference);
  }
  const observed = new Map();
  const failures = new Set();
  let recap = false;
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const clean = line.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "").trim();
    if (clean === "✖ failing tests:") {
      recap = true;
      continue;
    }
    const result = parseResult(clean);
    // Some retained logs concatenate workers. Suppress just the verbatim
    // failure repeats, then keep looking for the next worker's outcomes.
    if (recap && failures.delete(clean)) continue;
    if (recap && result) {
      recap = false;
      failures.clear();
    }
    if (result?.status === "failed") failures.add(clean);
    if (!result || !titles.has(result.title)) continue;
    const { title, status } = result;
    if (!observed.has(title))
      observed.set(title, { references: titles.get(title), status, lines: [], digest: sha });
    const row = observed.get(title);
    if (row.lines.length) row.status = "ambiguous";
    row.lines.push(i + 1);
  }
  return [...observed.values()];
}

if (require.main === module) {
  const args = process.argv.slice(2);
  assert.ok(!args.length || (args.length === 1 && args[0] === "--outstanding"));
  const cases = args.length ? outstandingCases() : indexCases();
  const files = new Set(fs.readFileSync(0, "utf8").split(/\r?\n/).filter(Boolean));
  const results = [];
  const counts = { files: 0, profiles: 0, matched: 0 };
  for (const file of files) {
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile() && stat.size <= 36 << 20);
    const bytes = fs.readFileSync(file);
    assert.ok(!bytes.includes(0), "Supply text evidence only.");
    const base = path.basename(file);
    const profile = profileFile.test(base) ? base.slice(0, -5) : undefined;
    const rows = scan(bytes, cases, profile);
    counts.files++;
    if (profile) counts.profiles++;
    if (rows.length) counts.matched++;
    results.push(...rows);
  }
  const totals = Object.create(null);
  for (const { status } of results) totals[status] = (totals[status] || 0) + 1;
  const review = results.filter(({ status }) => status !== "passed");
  console.log(JSON.stringify({ counts, totals, review }, null, 2));
}
module.exports = { indexCases, outstandingCases, scan };
