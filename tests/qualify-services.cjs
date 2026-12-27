const test = require("node:test");
const assert = require("node:assert/strict");

test("local HTTP measurements use nearest-rank percentiles and reject incomplete samples", () => {
  const { summarize } = require("../scripts/qualify-services.cjs");
  const samples = Array.from({ length: 100 }, (_, i) => 100 - i);
  assert.deepEqual(summarize(samples, 100), { requests: 100, p50ms: 50, p95ms: 95, p99ms: 99, maxMs: 100 });
  for (const invalid of [[], [NaN], [-1], [Infinity], [0.1, 0.2]]) assert.throws(() => summarize(invalid, 1));
});

test("comparison rejects unmatched workload, failed checks and invalid external samples", () => {
  const { compare, workload } = require("../scripts/qualify-services.cjs");
  const django = {
    runtime: "django",
    version: "5.2.1",
    workload,
    checks: { denied: true, isolated: true, restart: true, integrity: true },
    samples: { create: Array(workload.records).fill(1), list: Array(workload.reads).fill(2) },
  };
  assert.equal(compare(django).list.p95ms, 2);
  for (const value of [
    { ...django, runtime: "node" },
    { ...django, workload: { ...workload, limit: 3 } },
    { ...django, checks: { ...django.checks, isolated: false } },
    { ...django, samples: { ...django.samples, list: [] } },
    { ...django, version: "untrusted details" },
  ])
    assert.throws(() => compare(value));
});
test("the relational workload stays separate from default storage measurements", () => {
  const { compare, workload, relationalWorkload } = require("../scripts/qualify-services.cjs");
  assert.equal(relationalWorkload.storage, "relational");
  const external = {
    runtime: "django",
    version: "5.2.1",
    workload,
    checks: { denied: true, isolated: true, restart: true, integrity: true },
    samples: { create: Array(workload.records).fill(1), list: Array(workload.reads).fill(2) },
  };
  assert.throws(() => compare(external, relationalWorkload));
  assert.equal(compare({ ...external, workload: relationalWorkload }, relationalWorkload).list.p95ms, 2);
});

test("benchmark launches only an explicitly selected local fixture and rejects malformed startup metadata", () => {
  const { fixtureInfo } = require("../scripts/qualify-services.cjs");
  assert.deepEqual(fixtureInfo('{"runtime":"django","port":41234,"version":"5.2.20"}'), {
    port: 41234,
    version: "5.2.20",
  });
  for (const v of [
    { port: 6000, version: "5.2.20", runtime: "other" },
    { port: 0, version: "5.2.20", runtime: "django" },
    { runtime: "django", port: 5000, version: "5.2.20", url: "http://elsewhere" },
  ])
    assert.throws(() => fixtureInfo(JSON.stringify(v)));
});

test("a timed page must contain distinct, known IDs with matching values and an edit must reflect the winning request", () => {
  const { verifyPage, updatedQuantity } = require("../scripts/qualify-services.cjs");
  const expected = new Map([
    ["a", 1],
    ["b", 2],
  ]);
  const a = { claimId: "a", quantity: 1 },
    b = { claimId: "b", quantity: 2 };
  verifyPage([a, b], expected, 2);
  for (const page of [[a, a], [a, {}], [a], [a, { ...b, quantity: 3 }]])
    assert.throws(() => verifyPage(page, expected, 2));
  assert.equal(
    updatedQuantity([{ code: 409 }, { code: 200, data: { ...a, quantity: 102 } }], "a", [101, 102]),
    102,
  );
  for (const data of [a, b, { ...a, quantity: 102 }])
    assert.throws(() => updatedQuantity([{ code: 200, data }, { code: 409 }], "a", [101, 102]));
});

test("recorded comparisons retain identical workload, source identities and recomputable distributions", () => {
  const { verifyComparison } = require("../scripts/qualify-services.cjs");
  const runs = [1, 2].map((n) => require("./fixtures/runtime-benchmark/django-run-" + n + ".json"));
  verifyComparison(runs);
  for (const edit of [
    (r) => (r.django.sha256 = "0".repeat(64)),
    (r) => (r.generatedServices[0].generated.sha256 = "1".repeat(64)),
    (r) => r.django.samples.create.pop(),
    (r) => r.generatedServices[0].list.p95ms++,
    (r) => (r.django.checks.isolated = false),
    (r) => r.generatedServices.reverse(),
    (r) => (r.django.source = "import"),
    (r) => (r.generatedServices[1].concurrentUpdates = [200, 200]),
    (r) => r.django.reopened--,
    (r) => (r.workload.storage = "default"),
  ]) {
    const copy = structuredClone(runs);
    edit(copy[1]);
    assert.throws(() => verifyComparison(copy));
  }
});
