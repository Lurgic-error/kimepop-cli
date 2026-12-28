const test = require("node:test");
const assert = require("node:assert/strict");
const {
  compareOutcomes,
  verifyRepeat,
  repeatTable,
} = require("../../scripts/acceptance/register-followup.cjs");

const header =
  "route\taction\tdeclared effect\tHTTP 2xx\t2xx with editor frame\tHTTP 4xx or 5xx\tunknown or interrupted\tall requests\tstatuses\n";
const old = header + "/tickets\tissue\twrite\t0\t0\t1\t0\t1\t409 × 1\n";
const fresh = header + "/tickets\tissue\twrite\t1\t1\t0\t0\t1\t201 × 1\n";

test("follow-up evidence is distinct from the original and needs a successful editor response", () => {
  assert.equal(compareOutcomes(old, fresh)[0].later, 1);
  assert.equal(compareOutcomes(old, fresh)[0].original, 0);
  assert.equal(compareOutcomes(old, fresh.replace("1\t1", "1\t0"))[0].later, 0);
  assert.equal(compareOutcomes(fresh, old).length, 0);
});
test("a changed catalogue, repeated row or inconsistent result cannot close a gap", () => {
  for (const altered of [
    fresh.replace("issue", "read"),
    fresh.replace("write", "read"),
    fresh + fresh.slice(header.length),
    fresh.replace("1\t1", "0\t1"),
    fresh.replace("201 × 1", "409 × 1"),
    header,
  ]) {
    assert.throws(() => compareOutcomes(old, altered));
  }
});
test("repeats must have the exact failed title and successful worker, preserving the first exit", () => {
  const a = { log: "✖ issue (2ms)\n", exit: 1 };
  const b = { log: "✔ issue (3ms)\n", exit: 0 };
  assert.deepEqual(verifyRepeat("issue", a, b), [1, 1]);
  assert.equal(a.exit, 1);
  for (const bad of [
    { ...b, exit: 1 },
    { ...b, log: b.log.repeat(2) },
    { ...b, log: "✔ issue again (1ms)" },
    a,
  ])
    assert.throws(() => verifyRepeat("issue", a, bad));
  assert.throws(() => verifyRepeat("issue", b, b));
});

test("unknown responses stay unconfirmed and do not count as errors or successful retries", () => {
  const result = compareOutcomes(
    old,
    header +
      "/tickets\tissue\twrite\t0\t0\t0\t2\t2\tinterrupted × 1; unknown × 1\n",
  );
  assert.equal(result[0].later, 0);
  assert.equal(result[0].interrupted, 2);
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../scripts/register.cjs")) ? test : test.skip)("the offline register includes the current reviewed notes and does not contradict the native Oracle result", () => {
  const fs = require("node:fs"),
    path = require("node:path");
  const { readRegister } = require("../../scripts/register.cjs");
  const data = readRegister();
  const published = fs.readFileSync(
    path.join(__dirname, "../../docs/PLATFORM-REGISTER.html"),
    "utf8",
  );
  const snapshot = JSON.parse(
    published.match(
      /<script type="application\/json" id="snapshot">([\s\S]*?)<\/script>/,
    )[1],
  );
  assert.ok(
    JSON.stringify(snapshot.rows) === JSON.stringify(data.rows),
    "Rebuild the offline register with npm run register:build",
  );
  const service = data.rows.find((r) => r.id === "K17");
  assert.doesNotMatch(service.passed, /Native engine runs remain open/);
});

test("a cancelled sibling is preserved and a changed repeat input invalidates the comparison", (t) => {
  const fs = require("node:fs"),
    path = require("node:path");
  const root = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "kp-repeat-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, value) => fs.writeFileSync(path.join(root, name), value);
  const tree = "3 " + "b".repeat(64);
  write("tree", "a".repeat(40) + "\n" + tree + "\n");
  for (const run of ["first", "again"]) {
    for (const stage of ["before", "after"])
      write(run + "." + stage, "input " + tree + " matches\n");
    write(run + ".code", run === "first" ? "1" : "0");
  }
  write(
    "first.log",
    "✖ one (1ms)\n✖ two (2ms)\nℹ fail 1\nℹ cancelled 1\n✖ failing tests:\n✖ one (1ms)\n",
  );
  write("again.log", "✔ one (2ms)\n✔ two (3ms)\n");
  const compare = () => repeatTable(root, ["first=again"]);
  const lines = compare().trimEnd().split("\n");
  assert.equal(lines.length, 3);
  assert.match(lines[2], /^first\t1\t1\t1\t.*\ttwo$/);
  write("again.after", "different");
  assert.throws(compare, /tree changed/);
});
// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("the published follow-up covers every earlier editor gap on a matching catalogue", () => {
  const fs = require("node:fs"),
    path = require("node:path");
  const read = (file) =>
    fs.readFileSync(
      path.resolve(__dirname, "../../docs/evidence/seven", file),
      "utf8",
    );
  const gaps = compareOutcomes(
    read("combined/summit-review-final1-outcomes.tsv"),
    read("register-followup/outcomes.tsv"),
  );
  assert.equal(gaps.length, 9);
  assert.ok(gaps.every((r) => r.later > 0));
  assert.deepEqual(
    read("register-followup/operations.tsv").trimEnd().split("\n").slice(1),
    gaps.map((r) => Object.values(r).join("\t")),
  );
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("all 49 earlier locations have distinct mappings and eligible evidence, including the preview assertion", () => {
  const read = (file) =>
    require("node:fs")
      .readFileSync(
        require("node:path").join(
          __dirname,
          "../../docs/evidence/seven/register-followup",
          file + ".tsv",
        ),
        "utf8",
      )
      .trimEnd()
      .split("\n")
      .slice(1)
      .map((line) => line.split("\t"));
  const eligible = new Set(
    read("workers")
      .filter((row) => row[4] === "0" && row[6] === "true")
      .map((row) => row[0]),
  );
  const controls = read("controls");
  assert.equal(controls.length, 49);
  for (const column of [0, 1])
    assert.equal(new Set(controls.map((row) => row[column])).size, 49);
  const methods = { direct: 0, indirect: 0, assertion: 0 };
  for (const [, , label, source, method, result, tests] of controls) {
    assert.ok(label && result && result !== "pending" && tests);
    methods[method]++;
    if (source === "Summit") assert.equal(method, "indirect");
    else {
      assert.equal(source, "Focused");
      for (const file of tests.split(", ")) assert.ok(eligible.has(file), file);
      assert.equal(result, method === "direct" ? "click" : "clears on input");
    }
  }
  assert.deepEqual(methods, { direct: 41, indirect: 7, assertion: 1 });
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("unpaired references retain their earlier evidence separately from later passes and worker exits", () => {
  const read = (name) =>
    require("node:fs")
      .readFileSync(
        require("node:path").join(
          __dirname,
          "../../docs/evidence/seven/history-current",
          name + ".tsv",
        ),
        "utf8",
      )
      .trimEnd()
      .split("\n")
      .slice(1)
      .map((line) => line.split("\t"));
  const missing = read("cases").filter((row) => row[4] === "—");
  const reviewed = read("unpaired");
  assert.deepEqual(
    reviewed.map((row) => row.slice(0, 3)),
    missing.map(([id, , title, source]) => [id, title, source]),
  );
  const outcomes = new Map();
  for (const [
    ,
    title,
    ,
    status,
    log,
    line,
    digest,
    later,
    exit,
    file,
    lines,
    sha,
  ] of reviewed) {
    if (outcomes.has(title)) assert.equal(outcomes.get(title), status);
    outcomes.set(title, status);
    if (status === "aggregate label") {
      assert.deepEqual([log, line, digest], ["—", "—", "—"]);
      assert.match(
        file,
        /^network1\/screens\/(go|node)-(mysql|postgres|mongodb)\.json$/,
      );
    } else {
      assert.ok(["passed", "prerequisite missing"].includes(status));
      assert.match(digest, /^[a-f0-9]{64}$/);
      assert.match(line, /^[1-9]\d*$/);
    }
    assert.equal(later, "passed");
    assert.match(exit, /^[01]$/);
    assert.match(lines, /^\d+(,\d+)*$/);
    assert.match(sha, /^[a-f0-9]{64}$/);
  }
  assert.equal(reviewed.length, 166);
  for (const [s, count] of [
    ["passed", 102],
    ["prerequisite missing", 2],
    ["aggregate label", 6],
  ])
    assert.equal([...outcomes.values()].filter((x) => x === s).length, count);
});
