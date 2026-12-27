const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");

async function fixture() {
  const { scenario } = await import("../examples/designer/scenario.mjs");
  const { ownersOf } = await import("../gui/web/project-model.mjs");
  const lib = await import("../gui/web/project-report.mjs");
  const design = scenario();
  const a = design.architecture;
  const service = "beta";
  const revision = "a".repeat(64);
  const marker = "private-cache-marker";
  const library = { revision, tests: [] };
  a.requirements = [];
  function add(id, opts = {}) {
    const req = {
      id, service, module: "entry", workflow: "", rule: "", owner: marker, criteria: "Do not export " + marker,
      operation: "GET /api/v1/entries", test: randomUUID(), ...opts,
    };
    a.requirements.push(req);
    const entry = {
      id: req.test, name: marker, collection: marker, route: req.operation, module: req.module, stale: false,
      result: { source: revision, at: new Date().toISOString(), runId: randomUUID(), status: 200, passed: true, reason: marker },
    };
    library.tests.push(entry);
    return { req, entry };
  }
  const calls = [];
  const ctx = { a, modules: design.modules, services: ownersOf(design),
    evidence: async (name) => { calls.push(name); return library; } };
  return { a, add, ctx, lib, library, marker, calls };
}

test("an evidence review lists gaps without certifying a requirement or weakening the strict report", async () => {
  const { a, add, ctx, lib, library, marker, calls } = await fixture();
  const pass = add("R-PASS");
  const fail = add("R-FAIL");
  Object.assign(fail.entry.result, { passed: false, status: 403 });
  add("R-NO-LINK", { test: "", operation: "list" });
  add("R-NOT-RUN").entry.result = null;
  add("R-STALE").entry.stale = true;
  add("R-REVISION").entry.result.source = "b".repeat(64);
  add("R-WRONG-MODULE").entry.module = "private";
  add("R-WRONG-ROUTE").entry.route = "GET /private";
  add("R-INCOMPLETE").entry.result.runId = marker;
  add("R-DUPLICATE");
  library.tests.push(structuredClone(library.tests.at(-1)));
  add("R-MISSING");
  library.tests.pop();
  add("R-UNSAFE", { operation: "GET /private?query=" + marker, test: marker });
  const timeout = add("R-NO-RESPONSE");
  Object.assign(timeout.entry.result, { passed: false, status: null });
  add("R-BAD-STATUS").entry.result.status = 800;
  add("R-WORKFLOW", { workflow: "missing" });
  add("R-RULE", { rule: "missing" });
  add("R-UNAVAILABLE", { operation: "removed", test: "" });
  const ids = a.requirements.map((r) => r.id);
  const review = await lib.evidenceReview(ctx, ids);
  assert.deepEqual(calls, ["beta"]);
  assert.equal(review.project.profile, a.project.profile);
  assert.equal(review.project.id, a.project.id);
  assert.deepEqual(review.rows.map((r) => r.id), ids);
  assert.deepEqual(review.rows.map((r) => r.state), [
    "Response recorded", "Response recorded", "No linked test", "No run", "Stale evidence", "Stale evidence",
    "Endpoint changed", "Endpoint changed", "Invalid result", "Repeated test", "Missing test",
    "Invalid link", "No HTTP response", "Invalid result", "Workflow changed", "Rule changed", "Operation changed",
  ]);
  assert.equal(review.rows[0].assertion, "Met");
  assert.equal(review.rows[1].assertion, "Not met");
  assert.ok(review.rows.slice(2).every((r) => r.assertion === "Not verified"));
  assert.ok(review.rows.every((r) => !Object.hasOwn(r, "verdict")));
  assert.ok(Object.isFrozen(review.rows[0]));
  assert.throws(() => lib.projectReport(ctx, new Map([["beta", library]])), /run|source/i);
  const expected = ids.slice(2);
  for (const mode of ["gaps", "all"]) {
    const json = lib.serializeEvidence(review, mode, "json");
    const csv = lib.serializeEvidence(review, mode, "csv");
    const data = JSON.parse(json);
    assert.deepEqual(data.rows.map((r) => r.id), mode === "gaps" ? expected : ids);
    assert.deepEqual(csv.trim().split(/\r?\n/).slice(1).map((line) => line.split('"')[1]), data.rows.map((r) => r.id));
    assert.deepEqual(data.counts, { requirements: ids.length, reviewed: ids.length, gaps: expected.length,
      responses: 2, exported: data.rows.length });
    for (const bytes of [json, csv]) {
      assert.ok(!bytes.includes(marker));
      assert.ok(!bytes.includes("private?"));
      assert.ok(bytes.includes(timeout.entry.result.runId));
      for (const check of [pass, fail]) assert.equal(bytes.includes(check.entry.result.runId), mode === "all");
      assert.ok(!bytes.includes(library.tests.find((r) => r.stale).result.runId));
    }
  }
  assert.throws(() => lib.serializeEvidence({ ...review }, "all", "json"), /review/i);
  assert.throws(() => lib.serializeEvidence(review, "bad", "json"));
  assert.throws(() => lib.serializeEvidence(review, "gaps", "bad"));
});

test("review captures filtered identities before awaiting, and exports exact current IDs even when all checks responded", async () => {
  const { a, add, ctx, lib, library, calls } = await fixture();
  const first = add("A-ONE");
  const second = add("A-TWO");
  add("OUTSIDE", { service: "alpha" });
  const ids = [first.req.id, second.req.id];
  const expected = ids.slice();
  const pending = lib.evidenceReview(ctx, ids);
  first.req.id = "changed-later";
  ids.splice(1);
  a.project.profile = "business";
  const review = await pending;
  assert.deepEqual(calls, ["beta"]);
  assert.equal(review.project.profile, "distributed");
  assert.equal(review.counts.gaps, 0);
  assert.equal(review.counts.requirements, 3);
  assert.equal(review.counts.reviewed, 2);
  const originalRun = first.entry.result.runId;
  library.tests.length = 0;
  first.entry.result.runId = randomUUID();
  assert.deepEqual(JSON.parse(lib.serializeEvidence(review, "gaps", "json")).rows, []);
  const entries = JSON.parse(lib.serializeEvidence(review, "all", "json")).rows;
  assert.deepEqual(entries.map((r) => r.id), expected);
  assert.equal(entries[0].runId, originalRun);
  assert.ok(!lib.serializeEvidence(review, "all", "csv").includes("OUTSIDE"));
  for (const invalid of [[], ["bad"], ["A-TWO", "A-TWO"], [null], "A-TWO"])
    await assert.rejects(lib.evidenceReview(ctx, invalid));
});

test("unavailable source and read interruptions never borrow a prior library or leak private diagnostics", async () => {
  const { a, add, ctx, lib, marker, library } = await fixture();
  add("KNOWN");
  add("OFFLINE", { service: "alpha" });
  const ids = a.requirements.map((r) => r.id);
  const drafts = await lib.evidenceReview({ ...ctx, evidence: undefined }, ids);
  assert.ok(drafts.rows.every((r) => r.state === "Source required"));
  const unavailable = await lib.evidenceReview({
    ...ctx, evidence: async (name) => { if (name === "alpha") throw Error(marker); return library; },
  }, ids);
  assert.equal(unavailable.rows[1].state, "Lookup unavailable");
  assert.ok(!lib.serializeEvidence(unavailable, "all", "json").includes(marker));
  for (const httpStatus of [401, 403, 409, 422]) {
    await assert.rejects(lib.evidenceReview({ ...ctx, evidence: async () => {
      throw Object.assign(Error(marker), { httpStatus });
    } }, ids), (error) => !error.message.includes(marker) && /access|selection/i.test(error.message));
  }
  const controller = new AbortController();
  let reads = 0;
  await assert.rejects(lib.evidenceReview({ ...ctx, signal: controller.signal, evidence: async () => {
    reads++; controller.abort(); return library;
  } }, ids), /cancel|closed/i);
  assert.equal(reads, 1);
  a.requirements.push(a.requirements[0]);
  await assert.rejects(lib.evidenceReview(ctx, ids), /unique/i);
});

test("a later service lookup cannot rewrite an earlier observation or inject a malformed run identity", async () => {
  const { add, ctx, lib, library } = await fixture();
  const first = add("FIRST");
  const second = add("SECOND", { service: "alpha" });
  const recorded = first.entry.result.runId;
  const review = await lib.evidenceReview({ ...ctx, evidence: async (name) => {
    if (name === "beta") return library;
    first.entry.result.runId = randomUUID();
    second.entry.result.runId = [randomUUID()];
    return library;
  } }, ["FIRST", "SECOND"]);
  assert.equal(review.rows[0].runId, recorded);
  assert.equal(review.rows[1].state, "Invalid result");
  assert.equal(review.rows[1].runId, "");
});
