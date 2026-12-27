const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { unzipSync } = require("fflate");
const { architectureFiles } = require("../gui/architecture");
const { catalogueChanges, ownersOf, validateArchitecture } = require("../gui/web/project-model.mjs");
let evidenceReview, projectReport, serializeEvidence, serializeReport, scenario;
test.before(async () => {
  ({ evidenceReview, projectReport, serializeEvidence, serializeReport } = await import("../gui/web/project-report.mjs"));
  ({ scenario } = await import("../examples/designer/scenario.mjs"));
});

function fixture() {
  const design = scenario();
  const a = design.architecture;
  const services = ownersOf(design);
  const base = {
    service: "beta", module: "entry", operation: "list", workflow: "", rule: "",
    test: "", owner: "Team R", criteria: "Private acceptance text",
  };
  a.requirements = [
    { ...base, id: "OPEN" },
    { ...base, id: "OPTIONAL", disposition: "notApplicable", reason: "No partner data here." },
    { ...base, id: "PARTNER", disposition: "externalBlock", reason: "Awaiting partner access." },
  ];
  return { a, services, modules: design.modules };
}

test("optional owner declarations survive a project round trip without converting legacy records or other metadata", () => {
  const { a, services } = fixture();
  const before = structuredClone(a);
  before.requirements = a.requirements.map(({ disposition, reason, ...legacy }) => legacy);
  const save = (doc) => JSON.parse(architectureFiles(services, doc)["project.kimepop.json"]);
  assert.deepEqual(save(before), before);
  assert.deepEqual(save(a), a);
  const changes = catalogueChanges(before, a);
  assert.equal(changes.length, 2);
  assert.match(changes[0], /OPTIONAL.*Not applicable.*No partner data here/);
  assert.match(changes[1], /PARTNER.*Blocked by external dependency.*Awaiting partner access/);
  const legacy = projectReport({ ...fixture(), a: before });
  for (const output of ["csv", "html", "md"]) {
    assert.doesNotMatch(serializeReport(legacy, output), /Owner-declared reason/);
  }
});

test("declared exceptions require safe owner and reason, cannot assert a result or hide a test", async () => {
  const ctx = fixture();
  const { a, services } = ctx;
  const original = a.requirements[1];
  validateArchitecture(a, services);
  const patches = [
    { disposition: "Met" }, { disposition: "Partially met" }, { disposition: "Not met" },
    { disposition: null }, { disposition: false }, { disposition: ["notApplicable"] }, { verdict: "Met" },
    { test: randomUUID() }, { reason: null }, { reason: "" }, { reason: " ".repeat(3) },
    { reason: "Bearer private-marker" }, { reason: "x".repeat(601) }, { owner: " " },
    { owner: "api_key=private-marker" }, { disposition: undefined }, { reason: undefined },
  ];
  for (const patch of patches) {
    a.requirements[1] = JSON.parse(JSON.stringify({ ...original, ...patch }));
    assert.throws(() => architectureFiles(services, a));
    assert.throws(() => projectReport(ctx));
    await assert.rejects(evidenceReview(ctx, [original.id]));
  }
});

test("both CLIs retain owner declarations in a mixed Go and Node source archive and refuse manual verdicts", {
  skip: !process.env.KIMEPOP_GO,
}, async (t) => {
  const { starter, readDesign } = await import("../gui/web/design.mjs");
  const { architectureFor } = await import("../gui/web/project-model.mjs");
  const design = starter();
  design.database = design.nodeDatabase = "sqlite";
  design.modules[2].service = "partners";
  design.serviceProfiles = [{ name: "partners", runtime: "node", database: "sqlite" }];
  design.architecture = architectureFor(design);
  design.architecture.requirements = fixture().a.requirements.map((item, i) => ({
    ...item, service: i === 2 ? "partners" : design.name, module: i === 2 ? "supplier" : "product",
  }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-requirements-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const text = JSON.stringify(design);
  assert.deepEqual(readDesign(text).architecture, design.architecture);
  const invalid = structuredClone(design);
  invalid.architecture.requirements[1].disposition = "Met";
  fs.writeFileSync(path.join(dir, "design.json"), text);
  fs.writeFileSync(path.join(dir, "invalid.json"), JSON.stringify(invalid));
  const cli = require.resolve("../bin/cli");
  for (const [name, command, args] of [["go", process.env.KIMEPOP_GO, []], ["node", process.execPath, [cli]]]) {
    const run = (file, archive) => spawnSync(command, args.concat("build-design", file, "-o", archive), {
      cwd: dir, env: { ...process.env, KIMEPOP_NODE_CLI: cli }, timeout: 180000, stdio: "pipe",
    });
    const zip = name + ".zip";
    assert.equal(run("design.json", zip).status, 0, name + " accepts owner declarations");
    const files = unzipSync(fs.readFileSync(path.join(dir, zip)));
    const folder = design.name + "/";
    assert.ok(files[folder + "services/" + design.name + "/go.mod"]);
    assert.ok(files[folder + "services/partners/package.json"]);
    assert.deepEqual(JSON.parse(Buffer.from(files[folder + "project.kimepop.json"])), design.architecture);
    const rejected = run("invalid.json", "rejected.zip");
    assert.ok(Number.isInteger(rejected.status) && rejected.status !== 0);
    assert.ok(!fs.existsSync(path.join(dir, "rejected.zip")));
  }
  assert.equal(fs.readFileSync(path.join(dir, "design.json"), "utf8"), text);
});

test("declarations remain separate from observed HTTP responses, evidence gaps and unsupported claims", async () => {
  const ctx = fixture();
  const { a } = ctx;
  const library = { revision: "a".repeat(64), tests: [] };
  for (const [id, status] of [["PASSED", 200], ["FAILED", 503], ["OFFLINE", null]]) {
    const req = { ...a.requirements[0], id, test: randomUUID(), operation: "GET /api/v1/entries" };
    a.requirements.push(req);
    library.tests.push({ id: req.test, module: req.module, route: req.operation, stale: false,
      result: { at: new Date().toISOString(), runId: randomUUID(), source: library.revision, status, passed: status === 200 } });
  }
  const build = () => projectReport(ctx, new Map([["beta", library]]));
  const report = build();
  assert.deepEqual(report.rows.map(r => r.verdict), [
    "Not verified", "Not applicable", "Blocked by external dependency", "Partially met", "Not met", "Not verified",
  ]);
  assert.deepEqual(report.rows.map(r => r.assertion), [
    "Not verified", "Not verified", "Not verified", "Met", "Not met", "Not verified",
  ]);
  assert.equal(report.counts.observations, 3);
  assert.throws(() => serializeReport({ ...report }, "json"));
  for (const kind of ["json", "csv", "md", "html"]) {
    const output = serializeReport(report, kind);
    assert.match(output, /Owner-declared reason/);
    assert.match(output, /No partner data here/);
    assert.match(output, /Awaiting partner access/);
    assert.match(output, /Blocked by external dependency/);
  }
  ctx.evidence = async () => library;
  const review = await evidenceReview(ctx, a.requirements.map(r => r.id));
  assert.deepEqual(review.counts, { requirements: 6, reviewed: 6, gaps: 3, responses: 2, notApplicable: 1 });
  const gaps = JSON.parse(serializeEvidence(review, "gaps", "json"));
  assert.deepEqual(gaps.rows.map(r => r.id), ["OPEN", "PARTNER", "OFFLINE"]);
  assert.equal(gaps.rows[1].state, "Blocked by external dependency");
  for (const kind of ["json", "csv"]) {
    const output = serializeEvidence(review, "all", kind);
    assert.match(output, /Not applicable/);
    assert.match(output, /Blocked by external dependency/);
    assert.doesNotMatch(output, /Team R|Private acceptance|No partner data|Awaiting partner access/);
  }
  library.tests[0].stale = true;
  assert.throws(build, /source revision/);
  a.requirements[1].operation = "removed";
  assert.throws(build, /API operation/);
  const stale = await evidenceReview(ctx, ["OPTIONAL"]);
  assert.deepEqual(stale.rows.map(r => [r.state, r.gap]), [["Operation changed", true]]);
});
