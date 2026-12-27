const {test} = require("node:test");
const assert = require("node:assert/strict");
const {check} = require("./check-go-cases.cjs");

test("each reference result needs a unique entry and an executed Go test or explicit platform reason", () => {
  const header = "source\tgoTest\tplatformReason\tcase\n";
  const entry = "tests/ref.js:1\tTestPolicy\t\tprotect writes\n";
  const platform = "tests/ref.js:2\t\tCommonJS export only\tmodule.exports\n";
  const results = [["tests/ref.js:1", "protect writes"], ["tests/ref.js:2", "module.exports"]];
  const passed = "--- PASS: TestPolicy (0.00s)\n";
  const ledger = header + entry + platform;
  assert.deepEqual(check(ledger,results,passed),{total:2,mapped:1,platform:1,targets:1});
  for (const bad of [ledger+entry,header+entry,ledger.replace("CommonJS export only",""),ledger.replace("protect","skip")]){
    assert.throws(()=>check(bad,results,passed));
  }
  for (const bad of [results.slice(1),[...results,results[1]]]) assert.throws(()=>check(ledger,bad,passed));
  for (const bad of ["",passed.replace("PASS","SKIP"),passed.replace("Policy","PolicyExtra")]) assert.throws(()=>check(ledger,results,bad));
});

test("a shared reference contract needs every named Go test to pass", () => {
  const ledger = "source\tgoTest\tplatformReason\tcase\ntests/a.test.js:1\tTestRead,TestWrite\t\taccess\n";
  const cases = [["tests/a.test.js:1", "access"]];
  const read = "--- PASS: TestRead (0.01s)\n";
  const write = "--- PASS: TestWrite (0.01s)\n";
  assert.equal(check(ledger,cases,read+write).targets, 2);
  for (const output of [read,write]) assert.throws(()=>check(ledger,cases,output),/missing Go pass/);
  assert.throws(()=>check(ledger.replace("TestWrite","TestRead"),cases,read),/duplicate/);
});

test("the local gate accepts an optional file limit without accepting additional runner flags", () => {
  const {spawnSync} = require("node:child_process");
  const gate = require("node:path").join(__dirname, "verify-go.sh");
  const run = limit => spawnSync("sh", [gate], {
    env: {PATH:process.env.PATH, KIMEPOP_TEST_CONCURRENCY:limit}, encoding:"utf8"
  });
  for (const value of ["0", "-3", "1.5", "3 --test-only", "--test-only"]) {
    const result = run(value);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /KIMEPOP_TEST_CONCURRENCY/);
  }
  // No DSN is forwarded. Stop before the first real database operation.
  for (const value of ["", "1", "12"]) assert.match(run(value).stderr, /KIMEPOP_TEST_POSTGRES/);
});

test("long local race runs can extend the per-package timeout without disabling it or selecting fewer tests", () => {
  const {spawnSync} = require("node:child_process");
  const gate = require("node:path").join(__dirname, "verify-go.sh");
  const run = timeout => spawnSync("sh", [gate], {
    env: {PATH:process.env.PATH, KIMEPOP_GO_TEST_TIMEOUT:timeout}, encoding:"utf8"
  });
  for (const value of ["0", "0m", "15s", "120", "120m -run TestOne", "24h"]) {
    const result = run(value);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /KIMEPOP_GO_TEST_TIMEOUT/);
  }
  // Validation comes before the disposable database requirement.
  for (const value of ["", "60m", "90m", "120m"]) assert.match(run(value).stderr, /KIMEPOP_TEST_POSTGRES/);
});
