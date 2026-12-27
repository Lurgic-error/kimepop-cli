const test = require("node:test"),
  assert = require("node:assert/strict");
const { verify, run } = require("../scripts/qualify-deployment.cjs");
test("qualification rejects missing profiles, wrong revisions, failed checks and inconsistent samples", () => {
  const fixture = { base: "b".repeat(40), services: [] };
  for (const runtime of ["node", "go"])
    for (const database of ["sqlite", "postgres"])
      fixture.services.push({
        runtime,
        database,
        previous: "a".repeat(64),
        candidate: "b".repeat(64),
        restored: "a".repeat(64),
        records: 40,
        requests: 120,
        concurrency: 4,
        samples: Array(120).fill(2),
        latency: { requests: 120, p50ms: 2, p95ms: 2, p99ms: 2, maxMs: 2 },
        race: [200, 409, 409, 409],
        recovered: 40,
        rolledBack: 40,
        isolated: true,
        denied: true,
        oldKeyRejected: true,
        databaseVersion: "16.16",
        tls: true,
        crash: true,
        routeHistory: [404, 200, 404],
      });
  verify(fixture);
  for (const mutation of [
    (r) => r.services.pop(),
    (r) => delete r.services[0].latency,
    (r) => (r.services[1].routeHistory[2] = 200),
    (r) => (r.services[0] = r.services[1]),
    (r) => (r.services[1].oldKeyRejected = false),
    (r) => (r.services[0].samples[2] = -1),
    (r) => (r.services[2].candidate = r.services[2].previous),
    (r) => (r.services[3].restored = "c".repeat(64)),
    (r) => (r.services[0].race[2] = 200),
    (r) => (r.services[0].recovered = 39),
  ]) {
    const bad = structuredClone(fixture);
    mutation(bad);
    assert.throws(() => verify(bad));
  }
});
test(
  "rehearse two actual builds per service, database restore and hard termination",
  {
    skip: process.env.KP_REHEARSAL !== "1",
    timeout: 420000,
  },
  async () => {
    const report = await run();
    verify(report);
  },
);
