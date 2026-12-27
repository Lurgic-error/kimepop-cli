const test = require("node:test"),
  assert = require("node:assert/strict");
const { score, verifyFailover } = require("../scripts/qualification-probe.cjs");
const { verify } = require("../scripts/qualify-deployment.cjs");
function trial() {
  const batches = Array.from({ length: 120 }, (_, i) => [i * 500, i < 60 ? 1 : 2, 15, 16, 17, 18]);
  return {
    batches,
    elapsed: 60000,
    faultAt: 29520,
    exitAt: 29535,
    tls: "TLSv1.3",
    untrustedRejected: true,
    wrongHostRejected: true,
    isolated: true,
    retiredRejected: true,
    readOnlyDenied: true,
  };
}
test("probe rejects missing load, delayed or false cutovers and failed trust checks", () => {
  assert.deepEqual(score(trial()), {
    requests: 480,
    seconds: 60,
    readsPerSecond: 8,
    p95ms: 18,
    maxMs: 18,
    recoveryMs: 498,
  });
  for (const mutation of [
    (r) => r.batches.pop(),
    (r) => r.batches[0].pop(),
    (r) => (r.batches[5][2] = -1),
    (r) => (r.batches[6][4] = Infinity),
    (r) => (r.batches[60][1] = 1),
    (r) => (r.batches[7][1] = 2),
    (r) => (r.batches[68][0] = 0),
    (r) => (r.batches[40][3] = 3100),
    (r) => r.batches.forEach((b) => (b[4] = 610)),
    (r) => (r.elapsed = 59999),
    (r) => (r.elapsed = 75000),
    (r) => (r.exitAt = 30500),
    (r) => (r.faultAt = 25000),
    (r) => (r.tls = "TLSv1"),
    (r) => (r.untrustedRejected = false),
    (r) => (r.wrongHostRejected = false),
    (r) => (r.isolated = false),
    (r) => (r.retiredRejected = false),
    (r) => (r.readOnlyDenied = false),
  ]) {
    const bad = trial();
    mutation(bad);
    assert.throws(() => score(bad));
  }
});

test("the p95 and failover limits are inclusive and reject a measured overrun", () => {
  const boundary = trial();
  for (let i = 0; i < 25; i++) {
    boundary.batches[i][2] = 500;
    boundary.batches[i][0] += i;
  }
  boundary.batches[25][0] += 25;
  assert.equal(score(boundary).p95ms, 500);
  for (let i = 0; i < 25; i++) boundary.batches[i][2] = 501;
  assert.throws(() => score(boundary));
  const slow = trial();
  slow.batches[60][2] = 1520;
  for (let i = 61; i <= 63; i++) slow.batches[i][0] = 31521 + (i - 61) * 19;
  assert.equal(score(slow).recoveryMs, 2000);
  slow.batches[60][2] = 1521;
  assert.throws(() => score(slow));
});

test("a standard deployment rehearsal alone cannot attest to independent load or failover", () => {
  const evidence = structuredClone(require("./fixtures/runtime-benchmark/deployment-rehearsal.json"));
  verify(evidence);
  assert.throws(() => verifyFailover(evidence));
  evidence.failover = {
    version: 1,
    parallelProfiles: 4,
    probe: "c".repeat(64),
    runner: "d".repeat(64),
    goCLI: "e".repeat(64),
    ...Object.fromEntries(
      ["fixtures", "pgDump", "pgRestore", "postgres", "node", "openssl"].map((k) => [k, "f".repeat(64)]),
    ),
  };
  for (const s of evidence.services)
    s.drill = {
      observations: trial(),
      metrics: score(trial()),
      backup: "d".repeat(64),
      standby: s.candidate,
      beforeRestore: "d".repeat(64),
      killed: true,
      cutovers: 1,
      onlineVersion: 2,
    };
  evidence.finished = new Date(Date.parse(evidence.started) + 65000).toISOString();
  verifyFailover(evidence);
  for (const mutation of [
    (r) => r.services[0].drill.metrics.p95ms++,
    (r) => (r.services[1].drill.backup = "e".repeat(64)),
    (r) => (r.services[2].drill.standby = r.services[2].previous),
    (r) => (r.services[3].drill.killed = false),
    (r) => (r.services[0].drill.cutovers = 0),
    (r) => (r.services[0].drill.onlineVersion = 1),
    (r) => (r.failover.goCLI = ""),
    (r) => (r.failover.parallelProfiles = 5),
    (r) => (r.finished = r.started),
    (r) => r.services.pop(),
  ]) {
    const bad = structuredClone(evidence);
    mutation(bad);
    assert.throws(() => verifyFailover(bad));
  }
});

test("replay recorded local evidence and reject a substituted batch", () => {
  const evidence = require("./fixtures/runtime-benchmark/failover.json");
  verifyFailover(evidence);
  const changed = structuredClone(evidence);
  changed.services[2].drill.observations.batches[60] = changed.services[2].drill.observations.batches[59];
  assert.throws(() => verifyFailover(changed));
});
