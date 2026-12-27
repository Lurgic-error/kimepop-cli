// Match the original 30 feature groups to one complete, frozen verification run.
// A successful negative assertion is never counted as a historical test failure.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { readHistory, verifySources } = require("./behavior-history.cjs");

const ledgerDigest = "d422f1d9662ecb08c29d38ed916715abe6433cc0f3ba495697e122d8336089eb";
const history = path.join(__dirname, "../../docs/evidence/seven/history/behavior-results.tsv");
const extra = path.join(__dirname, "../../docs/evidence/seven/history-current/replays.tsv");
const hash = (text) => createHash("sha256").update(text).digest("hex");
const summary = "New and existing projects · ";

function namedResult(log, title) {
  const hits = [];
  for (const [i, raw] of log.split(/\r?\n/).entries()) {
    const line = raw.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
    if (line === "✖ failing tests:") break;
    const hit = /^(✔|✖) (.+?) \(\d+(?:\.\d+)?ms\)$/.exec(line);
    if (hit && hit[2] === title) hits.push({ outcome: hit[1] === "✔" ? "passed" : "failed", lines: [i + 1] });
  }
  assert.equal(hits.length, 1, "Missing or duplicate result for " + title);
  return hits[0];
}

// scripts/gui-live/live.cjs writes the checks with JSON.stringify(..., null, 2).
// Use the literal label and observed value, even when the expected value is zero.
function summaryChecks(text, pair, title) {
  const report = JSON.parse(text);
  assert.equal(report.runtime + "-" + report.engine, pair);
  assert.match(pair, /^(go|node)-(mysql|postgres|mongodb)$/);
  assert.ok(
    report.ok === true && report.checks.every((c) => c.ok === true),
    "The database run did not finish cleanly.",
  );
  assert.ok(text === JSON.stringify(report, null, 2), "Unexpected verification file format.");
  const labels = text.split("\n").flatMap((line, i) => (/^      "test": /.test(line) ? [i + 1] : []));
  assert.equal(labels.length, report.checks.length);
  const lines = [];
  function check(stage, name, expected) {
    const hits = report.checks.flatMap((c, i) => (c.stage === stage && c.test === name ? [i] : []));
    assert.equal(hits.length, 1, "Missing or repeated check for " + stage + " " + name);
    const i = hits[0];
    if (expected !== undefined)
      assert.ok(
        JSON.stringify(report.checks[i].observed) === JSON.stringify(expected),
        "Unexpected result for " + stage + " " + name,
      );
    lines.push(labels[i]);
  }
  if (title === "Migration · managed revision verified") {
    check("startup", "managed baseline");
    check("migration", "verified managed revision");
    check("migration", "modified API read", 200);
  } else if (title === "Data correction · applied once and prevented a repeated fill") {
    check("compound migration", "compound fill preview", 2);
    check("compound migration", "compound fill committed", 2);
    check("compound migration", "compound fill not repeated");
    for (const name of ["no preview writes", "no replay", "stale CLI rejected"]) check("migration", name);
    check("migration", "modified API read", 200);
  } else
    for (const stage of ["new", "existing"]) {
      switch (title) {
        case summary + "length, range, required and nested value checks":
          for (const name of ["short", "long", "min", "max", "nested min", "nested max", "required"])
            check(stage, name, 400);
          check(stage, "inclusive bound", 200);
          break;
        case summary + "duplicates, simultaneous composite keys and updates":
          check(stage, "duplicate");
          for (let j = 0; j < (stage === "new" ? 1 : 20); j++)
            check(stage, "concurrent duplicate " + j, [201, 409]);
          check(stage, "concurrent composite key", [201, 409]);
          check(stage, "distinct composite key", 201);
          check(stage, "composite key on update", 409);
          break;
        case summary + "saved defaults":
          check(stage, "defaults", [201, stage === "new" ? 0 : 2, false]);
          break;
        case summary + "invalid reference rejected":
          check(stage, "bad ref", 422);
          break;
        default:
          throw new Error("Unknown summary label.");
      }
    }
  return { outcome: "passed", lines };
}

// Each summary groups multiple observations. Link the actual assertion
// that best identifies the group, preserving all observations in checks.tsv.
const summaryLabels = new Map([
  ["Migration · managed revision verified", "verified managed revision"],
  ["Data correction · applied once and prevented a repeated fill", "compound fill committed"],
  [summary + "length, range, required and nested value checks", "short"],
  [summary + "duplicates, simultaneous composite keys and updates", "concurrent composite key"],
  [summary + "saved defaults", "defaults"],
  [summary + "invalid reference rejected", "bad ref"],
]);
function summaryLocation(script, title) {
  assert.ok(summaryLabels.has(title));
  const parts = script.split(JSON.stringify(summaryLabels.get(title)));
  assert.equal(parts.length, 2, "Missing or ambiguous summary source line.");
  return "scripts/gui-live/live.cjs:" + parts[0].split("\n").length;
}

// Declaration positions are navigation hints. A title fragment alone can
// never establish test success. Only the exact runner line can do that.
function sourceLocations(files) {
  const fragments = [];
  for (const [file, text] of files) {
    for (const match of text.matchAll(/\btest\s*\(/g)) {
      const start = match.index + match[0].length;
      const declaration = text.slice(start, start + 320).split(/=>|async\s*[\w(]|\btest\(|\n\s*}/, 1)[0];
      const at = file + ":" + text.slice(0, match.index).split("\n").length;
      for (const quoted of declaration.matchAll(/"([^"\n]*)"|'([^'\n]*)'|\x60([^\x60\n]*)\x60/g)) {
        for (const literal of (quoted[1] ?? quoted[2] ?? quoted[3]).split(/\$\{[^}]+\}/)) {
          if (literal.trim().length >= 12) fragments.push([literal.trim(), at]);
        }
      }
    }
  }
  return (name) => {
    const matches = fragments
      .filter(([part]) => name.includes(part))
      .sort((a, b) => b[0].length - a[0].length);
    assert.ok(
      matches.length && matches[0][0].length !== matches[1]?.[0].length,
      "Check the declaration of " + name,
    );
    return matches[0][1];
  };
}

function checkedFile(root, file, maxBytes) {
  assert.ok(file.split("/").every((p) => p && p !== ".." && p !== ".") && !file.includes("\\"));
  const src = path.join(fs.realpathSync(root), file);
  assert.ok(fs.realpathSync(src) === src, "Evidence must be a regular file.");
  const info = fs.statSync(src);
  assert.ok(info.isFile() && info.size <= maxBytes);
  return src;
}
function read(root, file) {
  return fs.readFileSync(checkedFile(root, file, 36 << 20), "utf8");
}

function verifyReplayInputs(text, roots) {
  const [header, ...rows] = text.trimEnd().split("\n");
  assert.equal(header, "file\tSHA-256\tmatching roots");
  assert.ok(rows.length);
  const seen = new Set();
  for (const row of rows) {
    const fields = row.split("\t");
    assert.equal(fields.length, 3);
    const [file, digest, locations] = fields;
    assert.match(digest, /^[a-f0-9]{64}$/);
    for (const location of locations.split(",")) {
      const [scope, ...relative] = location.split("/");
      assert.ok(Object.hasOwn(roots, scope), "Missing replay directory.");
      const key = location + "/" + file;
      assert.ok(!seen.has(key), "Repeated replay input.");
      seen.add(key);
      const source = checkedFile(roots[scope], [...relative, file].join("/"), 128 << 20);
      assert.equal(hash(fs.readFileSync(source)), digest, "Replay input changed.");
    }
  }
  return seen.size;
}

function observeRun(root, run, tree) {
  assert.match(run, /^[a-zA-Z][a-zA-Z0-9-]*$/);
  const check = read(root, run + ".before").trimEnd();
  assert.ok(check.endsWith(" " + tree + " matches"), "The frozen tree does not match " + run);
  assert.equal(read(root, run + ".after").trimEnd(), check, "The tree changed during " + run);
  const code = read(root, run + ".code").trim();
  assert.match(code, /^[01]$/, "Missing completed test worker.");
  const log = read(root, run + ".log");
  return { log, digest: hash(log), exit: Number(code) };
}
function readRun(root, run, tree) {
  const result = observeRun(root, run, tree);
  assert.equal(result.exit, 0, run + " did not pass");
  return result;
}
// Browser, host and private database runs use separate workers. A title in a
// different worker cannot fill a missing result in the requested suite.
const groups = {
  "gui-browser": "fullBrowser",
  "gui-host": "fullHost",
  "releasecheck-network": "network1",
  "releasecheck-extras-csv": "livecsv",
  "releasecheck-extras-formulas": "liveformulas",
  "reviewed-sql-iam": "livesql-iam",
  "isolated-workspace-iam": "liveworkspace-iam",
  "releasecheck-extras-tenants": "livetenants",
};
function caseLocations(features, runs, pairs) {
  const records = [];
  const index = (n) => String(n).padStart(2, "0");
  for (const feature of features) {
    for (const [i, { name, suite, evidence }] of feature.cases.entries()) {
      const [category, file] = evidence.split("/");
      const key = groups[category];
      const run = runs.get(key);
      assert.ok(run, "Missing run for " + category);
      const profile = /^(go|node)-(postgres|mysql|mongodb)\.json$/.exec(file);
      const summary = profile && key === "network1";
      const history = pairs.get(name);
      if (history) assert.ok(history.features.includes(feature.id), "Incorrect historical feature link.");
      records.push({
        id: index(feature.id) + "." + index(i + 1),
        suite,
        name,
        source: summary ? summaryLocation(run.liveScript, name) : run.locate(name),
        key,
        file,
        summary,
        history: history?.line ?? null,
      });
    }
  }
  return records;
}

// This cross-reference is useful when a worker is still running or failed.
// It is deliberately separate from the verified results and carries no verdict.
function caseScope(features, runs, pairs) {
  const rows = ["reference\tsuite\ttitle\ttest location\tearlier pair line"];
  const seen = new Set(),
    found = new Set();
  for (const { id, suite, name, source, summary, file, history } of caseLocations(features, runs, pairs)) {
    assert.ok(!seen.has(id));
    seen.add(id);
    if (history) found.add(name);
    const label = summary ? suite + " · " + file.slice(0, -5) : suite;
    const values = [id, label, name, source, history ?? "—"];
    assert.ok(values.every((value) => !/[\r\n\t]/.test(value)));
    rows.push(values.join("\t"));
  }
  assert.equal(found.size, pairs.size, "A historical title is outside this feature list.");
  return rows.join("\n") + "\n";
}

function observedCases(features, runs, pairs) {
  return caseLocations(features, runs, pairs).map(({ key, file, summary, ...row }) => {
    const run = runs.get(key);
    const text = summary ? run.files.get(file) : run.log;
    const result = summary ? summaryChecks(text, file.slice(0, -5), row.name) : namedResult(text, row.name);
    return {
      ...row,
      proof: summary ? key + "/screens/" + file : key + ".log",
      ...result,
      exit: run.exit,
      digest: summary ? hash(text) : run.digest,
    };
  });
}

function matchCurrent(features, runs, pairs) {
  const rows = observedCases(features, runs, pairs);
  for (const row of rows) {
    assert.equal(row.outcome, "passed", "The named test failed for " + row.name);
    if (row.exit !== undefined) assert.equal(row.exit, 0, "A required worker failed.");
  }
  return rows;
}

// Diagnostics may describe a failed worker. They have a different format from
// the passing reports, no write mode and a nonzero exit for any failed worker.
function observationTable(rows) {
  const lines = ["reference\tcase outcome\tworker exit\tresult\tresult lines\tSHA-256"];
  for (const { id, outcome, exit, proof, lines: at, digest } of rows) {
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.ok([0, 1].includes(exit));
    lines.push([id, outcome, exit, proof, at.join(","), digest].join("\t"));
  }
  return lines.join("\n") + "\n";
}
function loadPairs(original, replay) {
  const pairs = new Map(
    readHistory(original).map((item, i) => [item.name, { features: item.features, line: i + 2 }]),
  );
  for (const [i, item] of readHistory(replay).entries()) {
    assert.equal(item.order, "retrospective");
    assert.ok(!pairs.has(item.name), "A prior observation already exists for this test.");
    pairs.set(item.name, { features: item.features, line: "R" + (i + 2) });
  }
  return pairs;
}

function readLedger(file) {
  const data = read(path.dirname(file), path.basename(file));
  assert.equal(hash(data), ledgerDigest, "The original feature ledger changed.");
  return JSON.parse(data).features;
}

function sourceReader(pin) {
  const manifest = new Map(
    read(pin, "inputs.sha256")
      .trimEnd()
      .split("\n")
      .map((line) => [line.slice(66), line.slice(0, 64)]),
  );
  return (file) => {
    assert.match(file, /^(tests\/(?:browser\/)?|scripts\/gui-live\/)[a-zA-Z0-9.-]+\.cjs$/);
    const text = read(pin, "src/" + file);
    assert.equal(hash(text), manifest.get(file), "The test source changed.");
    return text;
  };
}

function emitTables(rows, digests) {
  const checks = ["reference\tsuite\ttitle\ttest location\tresult\tresult lines\tearlier pair line"];
  const used = new Set();
  const refs = new Set();
  for (const { id, suite, name, source, proof, lines, history } of rows) {
    assert.ok(/^\d\d\.\d\d$/.test(id) && !refs.has(id));
    refs.add(id);
    used.add(proof);
    used.add(source.split(":")[0]);
    const values = [id, suite, name, source, proof, lines.join(","), String(history ?? "")];
    assert.ok(values.every((s) => !/[\n\r\t]/.test(s)));
    checks.push(values.join("\t"));
  }
  const inputs = ["relative path\tSHA-256"];
  for (const file of [...used].sort()) {
    const digest = digests.get(file);
    assert.match(digest, /^[a-f0-9]{64}$/);
    inputs.push(file + "\t" + digest);
  }
  return { "checks.tsv": checks.join("\n") + "\n", "inputs.tsv": inputs.join("\n") + "\n" };
}

// The 36 aggregate rows each refer to one runtime and one database.
// The 310 remaining rows point to exact runner results.
const liveSources = {
  network1: [
    "scripts/gui-live/revisions.cjs",
    "scripts/gui-live/scopes.cjs",
    "scripts/gui-live/scheduled.cjs",
    "tests/operations-audit.cjs",
    "tests/operations-record-files.cjs",
  ],
  livecsv: ["scripts/gui-live/csv.cjs"],
  liveformulas: ["scripts/gui-live/formulas.cjs"],
  "liveworkspace-iam": ["tests/browser/workspace-access-live.cjs"],
  "livesql-iam": ["scripts/gui-live/sql-iam.cjs"],
  livetenants: ["tests/browser/tenant-deployments.cjs"],
};

function locateInputs(ledger, pin, focused = pin) {
  const features = readLedger(ledger);
  const source = read(pin, "tree");
  const [commit, tree] = source.trimEnd().split("\n");
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.match(tree, /^[1-9]\d* [0-9a-f]{64}$/);
  const lookup = sourceReader(pin);
  const digests = new Map();
  const runs = new Map();
  for (const key of Object.values(groups)) {
    const root = liveSources[key] ? pin : focused;
    const tests = liveSources[key] || JSON.parse(read(root, key + "/tests.json"));
    const locate = sourceLocations(
      new Map(
        tests.map((file) => {
          const body = lookup(file);
          digests.set(file, hash(body));
          return [file, body];
        }),
      ),
    );
    runs.set(key, { root, locate });
  }
  const script = "scripts/gui-live/live.cjs";
  const liveScript = lookup(script);
  runs.get("network1").liveScript = liveScript;
  digests.set(script, hash(liveScript));
  const pairs = loadPairs(fs.readFileSync(history, "utf8"), fs.readFileSync(extra, "utf8"));
  return { features, source, tree, runs, pairs, digests };
}
function resultInputs(ledger, pin, focused, readWorker) {
  const { features, source, tree, runs, pairs, digests } = locateInputs(ledger, pin, focused);
  for (const [key, run] of runs) {
    const result = readWorker(run.root, key, tree);
    Object.assign(run, result);
    digests.set(key + ".log", result.digest);
  }
  const files = new Map();
  for (const runtime of ["go", "node"])
    for (const engine of ["mysql", "postgres", "mongodb"]) {
      const file = runtime + "-" + engine + ".json";
      const proof = "network1/screens/" + file;
      const data = read(pin, proof);
      files.set(file, data);
      digests.set(proof, hash(data));
    }
  runs.get("network1").files = files;
  return { features, source, runs, pairs, digests };
}

function collect(ledger, pin, focused = pin) {
  const { features, source, runs, pairs, digests } = resultInputs(ledger, pin, focused, readRun);
  const rows = matchCurrent(features, runs, pairs);
  assert.equal(rows.length, 346);
  assert.equal(new Set(rows.map((r) => r.name)).size, 253);
  return { ...emitTables(rows, digests), "tree.txt": source };
}
if (require.main === module && process.argv[2] === "--replays") {
  assert.equal(
    process.argv.length,
    8,
    "Use --replays followed by the completion, replay, Coast, earlier product and Summit roots.",
  );
  const [completion, local, seven, past, summit] = process.argv.slice(3);
  const roots = { completion, local, seven, past, summit };
  const records = fs.readFileSync(extra, "utf8");
  loadPairs(fs.readFileSync(history, "utf8"), records);
  const items = readHistory(records);
  verifySources(items, roots);
  const inputs = read(path.dirname(extra), "replay-inputs.tsv");
  console.log(items.length, "supplemental pairs and", verifyReplayInputs(inputs, roots), "inputs matched.");
} else if (require.main === module && process.argv[2] === "--scope") {
  assert.equal(
    process.argv.length,
    5,
    "Use --scope followed by the original feature list and frozen run root.",
  );
  const { features, runs, pairs } = locateInputs(process.argv[3], process.argv[4]);
  process.stdout.write(caseScope(features, runs, pairs));
} else if (require.main === module && process.argv[2] === "--observations") {
  assert.ok(
    [5, 6].includes(process.argv.length),
    "Use --observations with the feature list, frozen run and optional focused run.",
  );
  const [ledger, pin, focused = pin] = process.argv.slice(3);
  const { features, runs, pairs } = resultInputs(ledger, pin, focused, observeRun);
  const rows = observedCases(features, runs, pairs);
  process.stdout.write(observationTable(rows));
  if (rows.some((row) => row.exit !== 0 || row.outcome !== "passed")) process.exitCode = 1;
} else if (require.main === module) {
  const [action, ledger, pin, out, focus] = process.argv.slice(2);
  assert.ok(
    ["--verify", "--write"].includes(action) && ledger && pin && out && process.argv.length <= 7,
    "Use --verify or --write followed by the original feature list, frozen run root and report folder. Supply the focused run folder last when separate.",
  );
  const files = collect(ledger, pin, focus);
  if (action === "--write") fs.mkdirSync(out, { mode: 0o700 });
  for (const [file, contents] of Object.entries(files)) {
    if (action === "--write") fs.writeFileSync(path.join(out, file), contents, { flag: "wx", mode: 0o600 });
    else assert.ok(read(out, file) === contents, file + " differs from the supplied evidence.");
  }
  console.log(
    "Matched 346 references across 30 features, including 247 named cases and 36 database summaries.",
  );
}
module.exports = {
  namedResult,
  summaryChecks,
  sourceLocations,
  readRun,
  observeRun,
  observedCases,
  observationTable,
  caseScope,
  matchCurrent,
  loadPairs,
  readLedger,
  sourceReader,
  emitTables,
  collect,
  verifyReplayInputs,
};
