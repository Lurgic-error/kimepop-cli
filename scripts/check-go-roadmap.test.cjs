const assert = require("node:assert/strict");
const test = require("node:test");
const {check} = require("./check-go-roadmap.cjs");

test("roadmap credit requires passing test evidence and a complete milestone", () => {
  const row = "01.01\t0.5.0\tFields\tExact\tverified\tTestAmounts TestBounds";
  const log = "--- PASS: TestAmounts (0.02s)\n--- PASS: TestBounds (0.04s)";
  assert.deepEqual(check([row], log, "0.5.0"), {verified: 1, partial: 0, open: 0});
  assert.throws(() => check([row], log.replace("TestBounds", "TestOther"), "0.5.0"), /TestBounds/);
  assert.throws(() => check([row, row], log, "0.5.0"), /duplicate/);
  assert.throws(() => check([row.replace("verified", "partial")], log, "0.5.0"), /incomplete/);
  assert.throws(() => check([row],log,"0.6.0"), /missing milestone/);
  assert.throws(() => check([row.replace("TestAmounts TestBounds","-")],log,"0.5.0"), /evidence/);
});

test("inventory verifies every credited behavior even in unfinished milestones", () => {
  const {inventory} = require("./check-go-roadmap.cjs");
  const rows = [
    "01.01\t0.5.0\tFields\tExact\tverified\tTestAmounts",
    "02.01\t0.8.0\tPrivacy\tReview\tpartial\tTestHistory",
    "02.02\t0.8.0\tPrivacy\tRequest\topen\t-",
  ];
  const log = "--- PASS: TestAmounts (0.02s)\n--- PASS: TestHistory (0.04s)\n";
  assert.deepEqual(inventory(rows, log), {
    "0.5.0": {verified: 1, partial: 0, open: 0},
    "0.8.0": {verified: 0, partial: 1, open: 1},
  });
  assert.throws(() => inventory(rows, log.replace("TestHistory", "TestHistoryOther")), /TestHistory/);
  assert.throws(() => inventory(rows, log + "    --- SKIP: TestHistory/postgres (0.00s)"), /skipped/);
  assert.throws(() => inventory(rows, log + "FAIL\tproject"), /failed/);
  assert.throws(() => check(rows, log, "0.8.0"), /incomplete/);
});

test("full native verification needs all four engines and both compatibility profiles", () => {
  const {checkNative} = require("./check-go-roadmap.cjs");
  const passes = ["TestLiveSQLServer","TestLiveOracle","TestLiveNodeHTTP","TestLiveDocumentHTTP"].map(name => "--- PASS: "+name+" (1s)");
  for (const driver of ["sqlite","postgres","sqlserver","oracle"]) {
    passes.push("compared 114 live HTTP responses against "+driver+" (104 exact, 10 explicit differences, 0 historical controls) compatibility=false");
    passes.push("compared 114 live HTTP responses against "+driver+" (106 exact, 0 explicit differences, 8 historical controls) compatibility=true");
  }
  checkNative(passes.join("\n"));
  for (const missing of passes) {
    assert.throws(() => checkNative(passes.filter(line => line !== missing).join("\n")));
  }
  for (const [expected, wrong] of [
    ["114 live", "113 live"],
    ["104 exact, 10 explicit differences, 0 historical controls", "96 exact, 18 explicit differences"],
    ["106 exact, 0 explicit differences, 8 historical controls", "114 exact, 0 explicit differences"],
    ["10 explicit differences", "9 explicit differences"],
    ["8 historical controls", "7 historical controls"],
  ]) assert.throws(() => checkNative(passes.join("\n").replace(expected, wrong)));
  assert.throws(() => checkNative(passes.join("\n")+"\n--- SKIP: TestLiveOracle (0s)"));
});
