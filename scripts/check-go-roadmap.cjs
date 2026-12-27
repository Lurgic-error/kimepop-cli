const assert = require("node:assert/strict");
const fs = require("node:fs");

function collect(rows, log, milestone) {
  assert(!/^\s*--- (FAIL|SKIP):|^FAIL\b/m.test(log), "failed or skipped verification");
  const phases = {};
  const seen = new Set();
  const passes = new Set(Array.from(log.matchAll(/^--- PASS: (Test\w+) /gm), m => m[1]));
  for (const row of rows) {
    const fields = row.split("\t");
    assert.equal(fields.length, 6, row);
    const [id, phase, category, behavior, status, evidence] = fields;
    assert.match(id, /^\d{2}\.\d{2}$/);
    assert(!seen.has(id), "duplicate " + id);
    seen.add(id);
    assert(category && behavior && ["verified", "partial", "open"].includes(status), row);
    assert.match(phase, /^\d+\.\d+\.\d+$/);
    if (milestone !== undefined && phase !== milestone) continue;
    const counts = phases[phase] ??= {verified: 0, partial: 0, open: 0};
    counts[status]++;
    if (status === "open") {
      assert.equal(evidence, "-");
      continue;
    }
    assert(evidence && evidence !== "-", "missing evidence for " + id);
    for (const test of evidence.split(" ")) {
      if (test === "deploy/verify.py") {
        assert(log.includes("Helm standard, enterprise, worker isolation and invalid configurations passed"), test);
      } else {
        assert(passes.has(test), "missing pass for " + id + " " + test);
      }
    }
  }
  return phases;
}

function inventory(rows, log) {
  return collect(rows, log);
}

function check(rows, log, milestone) {
  const counts = collect(rows, log, milestone)[milestone];
  assert(counts, "missing milestone " + milestone);
  const matched = counts.verified + counts.partial + counts.open;
  assert.equal(counts.verified, matched, "incomplete " + milestone + " " + JSON.stringify(counts));
  return counts;
}
function checkNative(log) {
  assert(!/^\s*--- (FAIL|SKIP):|^FAIL\b/m.test(log), "failed or skipped verification");
  const passed = new Set(Array.from(log.matchAll(/^--- PASS: (Test\w+) /gm), m => m[1]));
  for (const name of ["TestLiveSQLServer", "TestLiveOracle", "TestLiveNodeHTTP", "TestLiveDocumentHTTP"]) {
    assert(passed.has(name), "missing native verification for " + name);
  }
  for (const driver of ["sqlite", "postgres", "sqlserver", "oracle"]) {
    const prefix = "compared 114 live HTTP responses against " + driver;
    assert(log.includes(prefix + " (104 exact, 10 explicit differences, 0 historical controls) compatibility=false"), "missing strict " + driver);
    assert(log.includes(prefix + " (106 exact, 0 explicit differences, 8 historical controls) compatibility=true"), "missing compatibility " + driver);
  }
}
module.exports = {check, inventory, checkNative};

if (require.main === module) {
  const [milestone, ...paths] = process.argv.slice(2);
  const [header, ...rows] = fs.readFileSync("docs/GO-ROADMAP.tsv", "utf8").trimEnd().split(/\r?\n/);
  assert.equal(header, "id\tmilestone\tcategory\tbehavior\tstatus\tevidence");
  assert.equal(rows.length, 1421, "review roadmap inventory changes before updating this check");
  assert(paths.length > 0, "expected verification logs");
  const log = paths.map(path => fs.readFileSync(path, "utf8")).join("\n");
  if (milestone === "--native") {
    checkNative(log);
    console.log("Native database and HTTP compatibility checks passed");
  } else if (milestone === "--inventory") {
    console.log(JSON.stringify(inventory(rows, log), null, 2));
  } else {
    console.log("Roadmap evidence", milestone, check(rows, log, milestone));
  }
}
