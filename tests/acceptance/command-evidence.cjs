const test = require("node:test");
const assert = require("node:assert/strict");
const matrix = require("../../scripts/acceptance/command-surfaces.cjs");
const source = "../../scripts/acceptance/command-evidence.cjs";

test("the command index names the actual editor that takes the user action", () => {
  const known = {
    "admin-placement": "console",
    "archive-progress": "archive-job",
    "upgrade-framework": "app",
    "specification-review": "app",
    "source-inspector": "inspector",
    "workflow-files": "contract-tools",
    "field-csv": "migrations",
    indexes: "domain",
    "sqlite-references": "domain",
    "backup-recovery": "data",
    "inspector-api": "inspector",
    "node-docs-export": "client-export",
  };
  for (const [key, view] of Object.entries(known))
    assert.equal(matrix.find((v) => v.test === key)?.view, view, key);
});

function sample() {
  return {
    summary: { signature: "a".repeat(64) },
    sites: [{ id: "workbench.js:10:1", primary: true, tests: ["tests/browser/cli-reference.cjs"] }],
    workers: [
      {
        included: true,
        test: "tests/browser/cli-reference.cjs",
        testHash: "b".repeat(64),
        inputs: 1,
        pages: 1,
        workerExit: 0,
        errors: [],
      },
    ],
  };
}
test("command verification requires the named editor, an observed gesture and an eligible worker", () => {
  const { tasks } = require(source);
  const good = tasks(sample(), matrix.slice(0, 2));
  assert.deepEqual(
    good.map((x) => x.state),
    ["observed", "no successful run"],
  );
  for (const edit of [
    (r) => (r.sites[0].tests = ["tests/browser/gui.cjs"]),
    (r) => (r.sites[0].primary = false),
    (r) => (r.sites[0].id = "app.js:1:1"),
    (r) => (r.workers[0].included = false),
    (r) => (r.workers[0].workerExit = 1),
    (r) => (r.workers[0].errors = ["instrumentation"]),
    (r) => (r.workers[0].pages = 0),
    (r) => (r.workers[0].inputs = 0),
  ]) {
    const candidate = sample();
    edit(candidate);
    assert.notEqual(tasks(candidate, matrix.slice(0, 1))[0].state, "observed");
  }
});

test("a failed attempt is kept separate from a later passing command journey", () => {
  const { tasks, tsv } = require(source);
  const run = sample();
  run.workers.unshift({ ...run.workers[0], workerExit: 1, included: false });
  const rows = tasks(run, matrix.slice(0, 1));
  assert.equal(rows[0].state, "observed");
  assert.equal(rows[0].excluded, 1);
  assert.equal(rows[0].used, 1);
  const out = tsv(rows, run.summary.signature);
  assert.match(out, /workbench\.js:10:1/);
  assert.match(out, /cli-reference\.cjs/);
  assert.match(out, /b{64}/);
  assert.match(out, /a{64}/);
  assert.ok(!out.includes("instrumentation"));
});
