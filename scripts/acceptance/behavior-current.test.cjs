const fs = require("node:fs");
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const { namedResult, summaryChecks, sourceLocations, readRun } = require("./behavior-current.cjs");

test("a runner result needs an exact title, outcome and unambiguous line", () => {
  const log = [
    "# ✔ submit (9ms)",
    "✔ submit another record (42ms)",
    "✔ submit (10.9ms)",
    "✖ view (2ms)",
    "﹣ verify (1ms) # SKIP",
    "✖ failing tests:",
    "✖ view (2ms)",
  ].join("\n");
  assert.deepEqual(namedResult(log, "submit"), { outcome: "passed", lines: [3] });
  assert.deepEqual(namedResult(log, "view"), { outcome: "failed", lines: [4] });
  assert.throws(() => namedResult(log, "sub"));
  assert.throws(() => namedResult(log, "verify"));
  assert.throws(() => namedResult("✖ save (8ms)\n✔ save (4ms)", "save"));
});

const title = "New and existing projects · saved defaults";
function fixture() {
  return {
    runtime: "go",
    engine: "mysql",
    ok: true,
    checks: [
      { stage: "new", test: "defaults", ok: true, observed: [201, 0, false] },
      { stage: "existing", test: "defaults", ok: true, observed: [201, 2, false] },
    ],
  };
}
const fmt = (obj) => JSON.stringify(obj, null, 2);
test("both project lifecycles must verify the declared defaults on the right database and runtime", () => {
  const bytes = fmt(fixture());
  const result = summaryChecks(bytes, "go-mysql", title);
  assert.equal(result.outcome, "passed");
  assert.equal(result.lines.length, 2);
  for (const no of result.lines) assert.equal(bytes.split("\n")[no - 1].trim(), '"test": "defaults",');
  assert.throws(() => summaryChecks(bytes, "go-postgres", title));
  assert.throws(() => summaryChecks(bytes, "node-mysql", title));
  assert.throws(() => summaryChecks(bytes, "go-mysql", "unrecognised label"));
  for (const mutate of [
    (x) => x.checks.pop(),
    (x) => x.checks.push(x.checks[1]),
    (x) => (x.checks[1].observed[2] = 0),
    (x) => (x.checks[0].observed[1] = null),
    (x) => (x.checks[0].ok = false),
    (x) => (x.ok = false),
  ]) {
    const value = fixture();
    mutate(value);
    assert.throws(() => summaryChecks(fmt(value), "go-mysql", title));
  }
});
test("a correct refusal is a successful assertion, never an earlier failing test", () => {
  const sample = fixture();
  for (const row of sample.checks) Object.assign(row, { test: "bad ref", observed: 422 });
  const label = "New and existing projects · invalid reference rejected";
  assert.equal(summaryChecks(fmt(sample), "go-mysql", label).outcome, "passed");
  sample.checks[0].observed = 200;
  assert.throws(() => summaryChecks(fmt(sample), "go-mysql", label));
});
test("a runtime variant binds to a single matching test declaration", () => {
  const a = new Map([
    [
      "tests/synthetic.cjs",
      'const label = "unrelated regression";\n  test(runtime + " schema preview stays scoped", async () => {});',
    ],
  ]);
  const locate = sourceLocations(a);
  assert.equal(locate("go schema preview stays scoped"), "tests/synthetic.cjs:2");
  assert.throws(() => locate("unrelated regression"));
  a.set("tests/other.cjs", a.values().next().value);
  assert.throws(() => sourceLocations(a)("go schema preview stays scoped"));
});
test("an incomplete, stale or unsuccessful run cannot be presented as a clean pass", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-results-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tree = "45 " + "a".repeat(64),
    expected = "/synthetic/tree " + tree + " matches\n";
  const file = (suffix, text) => fs.writeFileSync(path.join(dir, "fullHost." + suffix), text);
  file("before", expected);
  file("log", "✔ save (10ms)\n");
  assert.throws(() => readRun(dir, "fullHost", tree));
  file("code", "0\n");
  file("after", expected.replace("45 ", "46 "));
  assert.throws(() => readRun(dir, "fullHost", tree));
  file("after", expected);
  file("code", "1\n");
  assert.throws(() => readRun(dir, "fullHost", tree));
  file("code", "0\n");
  assert.equal(readRun(dir, "fullHost", tree).log, "✔ save (10ms)\n");
  assert.throws(() => readRun(dir, "../fullHost", tree));
  fs.renameSync(path.join(dir, "fullHost.log"), path.join(dir, "other.log"));
  fs.symlinkSync("other.log", path.join(dir, "fullHost.log"));
  assert.throws(() => readRun(dir, "fullHost", tree));
});

test("the same title may verify two features and only the historical index can grant an earlier pair", () => {
  const { matchCurrent } = require("./behavior-current.cjs");
  const name = "existing account controls";
  const ledger = [1, 2].map((id) => ({
    id,
    cases: [{ name, suite: "Browser", evidence: "gui-browser" }],
  }));
  const runs = new Map([
    ["fullBrowser", { log: "✔ " + name + " (12ms)\n", locate: () => "tests/browser/project.cjs:4" }],
  ]);
  const result = matchCurrent(ledger, runs, new Map());
  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((r) => r.id),
    ["01.01", "02.01"],
  );
  assert.ok(result.every((r) => r.history === null));
  assert.ok(result.every((r) => r.lines.join(",") === "1"));
  const paired = matchCurrent(ledger, runs, new Map([[name, { features: [1, 2], line: 3 }]]));
  assert.ok(paired.every((r) => r.history === 3));
  assert.throws(() => matchCurrent(ledger, runs, new Map([[name, { features: [1], line: 3 }]])));
  ledger[0].cases[0].evidence = "gui-host";
  assert.throws(() => matchCurrent(ledger, runs, new Map()));
});
test("a failed assertion cannot inherit a run's general success", () => {
  const { matchCurrent } = require("./behavior-current.cjs");
  const name = "existing account controls";
  const ledger = [{ id: 1, cases: [{ name, suite: "Project host", evidence: "gui-host" }] }];
  const runs = new Map([
    ["fullHost", { log: "✖ " + name + " (1ms)\n", locate: () => "tests/synthetic.cjs:1" }],
  ]);
  assert.throws(() => matchCurrent(ledger, runs, new Map()), /failed/);
});

test("the portable result tables retain one line per reference, never arbitrary response data", () => {
  const { emitTables } = require("./behavior-current.cjs");
  const rows = [
    {
      id: "01.01",
      suite: "Browser",
      name: "existing account controls",
      source: "tests/browser/project.cjs:4",
      proof: "fullBrowser.log",
      lines: [7],
      history: 3,
      observed: "Do not publish",
    },
  ];
  const sources = new Map([
    ["tests/browser/project.cjs", "b".repeat(64)],
    ["fullBrowser.log", "a".repeat(64)],
  ]);
  const files = emitTables(rows, sources);
  assert.ok(!JSON.stringify(files).includes("Do not publish"));
  assert.equal(files["checks.tsv"].trim().split("\n").length, 2);
  assert.equal(files["inputs.tsv"].trim().split("\n").length, 3);
  const lines = files["checks.tsv"].split("\n");
  assert.match(
    lines[1],
    /^01\.01\tBrowser\texisting account controls\ttests\/browser\/project\.cjs:4\tfullBrowser\.log\t7\t3$/,
  );
  assert.throws(() => emitTables([...rows, ...rows], sources));
  assert.throws(() => emitTables([{ ...rows[0], name: "extra\tdata" }], sources));
  assert.throws(() => emitTables(rows, new Map()));
});
test("the original feature list and the documented test sources must match their digests", (t) => {
  const { readLedger, sourceReader } = require("./behavior-current.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-manifest-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "ledger.json"), "{}");
  assert.throws(() => readLedger(path.join(dir, "ledger.json")), /feature ledger changed/i);
  const src = "tests/synthetic.cjs";
  const bytes = 'test("local check", () => {});';
  const digest = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
  fs.mkdirSync(path.join(dir, "src", "tests"), { recursive: true });
  fs.writeFileSync(path.join(dir, "inputs.sha256"), digest + "  " + src + "\n");
  fs.writeFileSync(path.join(dir, "src", src), bytes);
  const read = sourceReader(dir);
  assert.equal(read(src), bytes);
  fs.writeFileSync(path.join(dir, "src", src), bytes + " ");
  assert.throws(() => read(src));
  assert.throws(() => read("tests/../ledger.json"));
  assert.throws(() => read("../../outside"));
});

test("retrospective results do not replace or double-count earlier matching failures", () => {
  const { loadPairs } = require("./behavior-current.cjs");
  const header = "features\tname\torder\tfailed\tline\tsha256\tpassed\tline\tsha256";
  const line = (name, order) =>
    ["16", name, order, "local/before.log", "1", "a".repeat(64), "seven/after.log", "1", "b".repeat(64)].join(
      "\t",
    );
  const original = header + "\n" + line("first test", "recorded");
  const replay = header + "\n" + line("second test", "retrospective");
  const pairs = loadPairs(original, replay);
  assert.equal(pairs.get("first test").line, 2);
  assert.equal(pairs.get("second test").line, "R2");
  assert.throws(() => loadPairs(original, replay.replace("second", "first")));
  assert.throws(() => loadPairs(original, replay.replace("retrospective", "recorded")));
});
// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("the on-disk replay supplement stays separate and covers both the picker and tenant settings", () => {
  const { readHistory } = require("./behavior-history.cjs");
  const { loadPairs } = require("./behavior-current.cjs");
  const folder = path.resolve(__dirname, "../../docs/evidence/seven");
  const initial = fs.readFileSync(path.join(folder, "history/behavior-results.tsv"), "utf8");
  const extra = fs.readFileSync(path.join(folder, "history-current/replays.tsv"), "utf8");
  const added = readHistory(extra);
  assert.equal(loadPairs(initial, extra).size, readHistory(initial).length + added.length);
  assert.ok(added.some((row) => row.features.includes(6)));
  assert.ok(added.some((row) => row.features.includes(16)));
});

test("supplementary inputs must be identical across the pinned and earlier test directories", (t) => {
  const { verifyReplayInputs } = require("./behavior-current.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-inputs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const roots = { local: dir, seven: dir, past: dir };
  const binary = Buffer.from([0xff, 0x00, 0x01, 0xfe]);
  const source = require("node:crypto").createHash("sha256").update(binary).digest("hex");
  const heading = "file\tSHA-256\tmatching roots\n";
  const row = "test.cjs\t" + source + "\tlocal/earlier,seven/later\n";
  const verify = (text) => verifyReplayInputs(heading + text, roots);
  for (const name of ["earlier", "later"]) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, "test.cjs"), binary);
  }
  assert.equal(verify(row), 2);
  assert.throws(() => verify(row.replace("local/earlier", "local/../earlier")));
  assert.throws(() => verify(row.replace("seven", "unknown")));
  assert.throws(() => verify(row.replace("test.cjs", "../earlier/test.cjs")));
  assert.throws(() => verify(row + row));
  fs.writeFileSync(path.join(dir, "earlier/test.cjs"), "changed");
  assert.throws(() => verify(row));
  fs.rmSync(path.join(dir, "earlier/test.cjs"));
  fs.symlinkSync("../later/test.cjs", path.join(dir, "earlier/test.cjs"));
  assert.throws(() => verify(row));
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("the migration replay records only the two document drivers with reproducible JSON failures", () => {
  const { readHistory } = require("./behavior-history.cjs");
  const root = path.resolve(__dirname, "../../docs/evidence/seven/history-current");
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const before = "local/revision-pair/runs/base1";
  const after = "local/revision-pair/runs/fixed1";
  const rows = readHistory(read("replays.tsv")).filter((row) => row.failed.file.startsWith(before + "/"));
  assert.deepEqual(
    rows.map((row) => row.name),
    ["mysql", "mongodb"].map((driver) => "go " + driver + " checks and reverses unused schema additions"),
  );
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(row.features, [3]);
    assert.equal(row.failed.file, before + "/revisions/test.log");
    assert.equal(row.passed.file, after + "/revisions/test.log");
    assert.equal(row.failed.line, index + 2);
    assert.equal(row.passed.line, index + 2);
  }
  const input = read("replay-inputs.tsv").split("\n").find((row) => row.startsWith("scripts/gui-live/revisions.cjs\t"));
  assert.ok(input && input.endsWith("summit/src," + before + "/src," + after + "/src"));
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("the old generator comparison checks both the parser and the generated examples against one catalog", () => {
  const { readHistory } = require("./behavior-history.cjs");
  const folder = path.resolve(__dirname, "../../docs/evidence/seven/history-current");
  const entries = readHistory(fs.readFileSync(path.join(folder, "replays.tsv"), "utf8"));
  const rows = entries.filter((entry) => entry.failed.file === "local/catalog1/earlier.log");
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((row) => row.features),
    [[6], [6]],
  );
  assert.match(rows[0].name, /^Node generator preserves scope/);
  assert.match(rows[1].name, /^generated examples satisfy/);
  assert.equal(rows[0].failed.digest, rows[1].failed.digest);
  assert.equal(rows[0].passed.digest, rows[1].passed.digest);
  const sources = fs.readFileSync(path.join(folder, "replay-inputs.tsv"), "utf8");
  for (const file of [
    "tests/browser/fields-scope.cjs",
    "gui/web/field-options.mjs",
    "templates/core/utils/fieldValues.js",
  ]) {
    const line = sources.split("\n").find((row) => row.startsWith(file + "\t"));
    assert.ok(line && line.endsWith(",seven/src"), "Test and catalog bytes must match the frozen input.");
  }
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("the tenant review comparison retains identical test code and different product styles on the two pins", () => {
  const { readHistory } = require("./behavior-history.cjs");
  const folder = path.resolve(__dirname, "../../docs/evidence/seven/history-current");
  const entries = readHistory(fs.readFileSync(path.join(folder, "replays.tsv"), "utf8"));
  const match = entries.find((row) => row.name === "node sqlite isolates index reviews, source and receipts");
  assert.ok(match);
  assert.deepEqual(match.features, [7]);
  assert.equal(match.failed.file, "local/coast-index2/fullBrowser.log");
  assert.equal(match.passed.file, "local/summit-index1/fullBrowser.log");
  const inputs = fs
    .readFileSync(path.join(folder, "replay-inputs.tsv"), "utf8")
    .trimEnd()
    .split("\n")
    .map((row) => row.split("\t"));
  const records = (file) => inputs.filter((row) => row[0] === file);
  assert.deepEqual(
    records("tests/browser/tenant-indexes.cjs").map((r) => r[2]),
    ["seven/src,summit/src"],
  );
  assert.equal(new Set(records("gui/web/domain.css").map((r) => r[1])).size, 2);
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("the MongoDB docs comparison keeps the named test, common CLI invocation and native control separate", () => {
  const { readHistory } = require("./behavior-history.cjs");
  const folder = path.resolve(__dirname, "../../docs/evidence/seven/history-current");
  const read = (name) => fs.readFileSync(path.join(folder, name), "utf8");
  const name = "generated mongodb applications include all OpenAPI annotations with the pinned docs dependency";
  const pair = readHistory(read("replays.tsv")).find((row) => row.name === name);
  assert.ok(pair, "The named MongoDB case needs both matching product results.");
  assert.equal(pair.order, "retrospective");
  assert.deepEqual(pair.features, [19]);
  assert.equal(pair.failed.file, "local/docs1/earlier/test.log");
  assert.equal(pair.passed.file, "local/docs1/later/test.log");
  const inputs = read("replay-inputs.tsv").trimEnd().split("\n").map((line) => line.split("\t"));
  const input = (file) => inputs.find(([name]) => name === file);
  assert.equal(
    input("tests/generated-dependencies.cjs")[2],
    "local/docs1/earlier,local/docs1/later,local/docs1/explicit,seven/src",
  );
  assert.equal(input("bin/cli.js")[2], "local/docs1/earlier,local/docs1/later");
  assert.equal(input("bin/cli.js")[1], input("docs1/adapter.cjs")[1]);
  assert.notEqual(input("docs1/earlier/metadata")[1], input("docs1/later/metadata")[1]);
  assert.notEqual(input("docs1/explicit/test.log")[1], pair.passed.digest);
  assert.equal(input("docs1/explicit/exit")[1], input("docs1/later/exit")[1]);
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("only the matched IAM consumer assertions count, excluding the earlier unsupported file field", () => {
  const { readHistory } = require("./behavior-history.cjs");
  const folder = path.resolve(__dirname, "../../docs/evidence/seven/history-current");
  const read = (name) => fs.readFileSync(path.join(folder, name), "utf8");
  const name = "IAM catalogs only declare file permissions for opted-in managed modules or explicit consumers";
  const pair = readHistory(read("replays.tsv")).find((row) => row.name === name);
  assert.ok(pair, "The consumer path needs its own comparison on both generators.");
  assert.equal(pair.order, "retrospective");
  assert.deepEqual(pair.features, [14]);
  assert.equal(pair.failed.file, "local/iam1/earlier/test.log");
  assert.equal(pair.passed.file, "local/iam1/later/test.log");
  const inputs = read("replay-inputs.tsv").trimEnd().split("\n").map((line) => line.split("\t"));
  const sha = (file) => inputs.find(([name]) => name === "iam1/" + file)[1];
  const testCopies = entriesFor("tests/operations-record-files.cjs");
  function entriesFor(file) {
    return inputs.filter(([name, , roots]) => name === file && roots.includes("local/iam1/"))
      .map(([, digest, roots]) => [digest, roots]);
  }
  assert.deepEqual(testCopies, [
    [sha("original.cjs"), "local/iam1/original-earlier,local/iam1/original-later,local/iam1/explicit,seven/src"],
    [sha("consumer-first.cjs"), "local/iam1/earlier,local/iam1/later"],
  ]);
  assert.notEqual(sha("original.cjs"), sha("consumer-first.cjs"));
  assert.deepEqual(entriesFor("bin/cli.js"), [
    [sha("adapter.cjs"), "local/iam1/original-earlier,local/iam1/original-later,local/iam1/earlier,local/iam1/later"],
  ]);
  assert.notEqual(sha("original-earlier/test.log"), pair.failed.digest);
  assert.notEqual(sha("earlier/metadata"), sha("later/metadata"));
  assert.equal(sha("explicit/exit"), sha("later/exit"));
});

test("the source-only map cannot award an earlier pair or claim an old result as current", () => {
  const { caseScope, matchCurrent } = require("./behavior-current.cjs");
  const name = "fixture browser test";
  const cases = [
    { name, suite: "Browser", evidence: "gui-browser", outcome: "passed" },
    {
      name: title,
      suite: "Live database",
      evidence: "releasecheck-network/go-postgres.json",
      outcome: "passed",
    },
  ];
  const features = [{ id: 8, cases }];
  const runs = new Map([
    ["fullBrowser", { locate: () => "tests/browser/fixture.cjs:2" }],
    ["network1", { liveScript: '// fixture\ncheck(valid, "defaults", result)' }],
  ]);
  const pairs = new Map([[name, { features: [8], line: "R4" }]]);
  const rows = caseScope(features, runs, pairs).trimEnd().split("\n");
  assert.equal(rows.length, 3);
  assert.equal(rows[1], "08.01\tBrowser\tfixture browser test\ttests/browser/fixture.cjs:2\tR4");
  assert.equal(rows[2], "08.02\tLive database · go-postgres\t" + title + "\tscripts/gui-live/live.cjs:2\t—");
  assert.doesNotMatch(rows.join("\n"), /passed|failed|result lines/i);
  assert.throws(() => matchCurrent(features, runs, pairs));
  const runner = runs.get("network1"),
    original = runner.liveScript;
  for (const script of ["", original + original]) {
    runner.liveScript = script;
    assert.throws(() => caseScope(features, runs, pairs), /summary source/);
  }
  runner.liveScript = original;
  assert.throws(() => caseScope(features, runs, new Map([["other test", { features: [8], line: 2 }]])));
  assert.throws(() => caseScope([...features, ...features], runs, pairs));
  cases[0].name = "invalid\nentry";
  assert.throws(() => caseScope(features, runs, new Map()));
});

test("diagnostic rows retain failed worker and case outcomes without weakening the completion check", (t) => {
  const {
    observeRun,
    observedCases,
    readRun,
    matchCurrent,
    observationTable,
  } = require("./behavior-current.cjs");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "kp-worker-"));
  t.after(() => fs.rmSync(folder, { force: true, recursive: true }));
  const tree = "145 " + "a".repeat(64);
  const stamp = "/synthetic/src " + tree + " matches\n";
  const file = (ext, body) => fs.writeFileSync(path.join(folder, "fullBrowser." + ext), body);
  file("before", stamp);
  file("after", stamp);
  file("code", "1\n");
  file("log", "private response\n✔ saved (7ms)\n✖ failed save (3ms)\n");
  const worker = observeRun(folder, "fullBrowser", tree);
  assert.equal(worker.exit, 1);
  assert.throws(() => readRun(folder, "fullBrowser", tree), /did not pass/);
  worker.locate = () => "tests/browser/fixture.cjs:2";
  const runs = new Map([["fullBrowser", worker]]);
  const features = [
    {
      id: 8,
      cases: ["saved", "failed save"].map((name) => ({ name, suite: "Browser", evidence: "gui-browser" })),
    },
  ];
  const rows = observedCases(features, runs, new Map());
  assert.deepEqual(
    rows.map((row) => [row.outcome, row.exit]),
    [
      ["passed", 1],
      ["failed", 1],
    ],
  );
  const tsv = observationTable(rows);
  assert.ok(tsv.includes("08.01\tpassed\t1\tfullBrowser.log\t2\t"));
  assert.ok(tsv.includes("08.02\tfailed\t1\tfullBrowser.log\t3\t"));
  assert.ok(!tsv.includes("private response"));
  assert.throws(() => matchCurrent(features, runs, new Map()));
  file("code", "interrupted\n");
  assert.throws(() => observeRun(folder, "fullBrowser", tree));
  file("code", "1\n");
  file("after", "different\n");
  assert.throws(() => observeRun(folder, "fullBrowser", tree));
});
