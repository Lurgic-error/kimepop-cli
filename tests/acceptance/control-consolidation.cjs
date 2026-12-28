const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { inspect } = require("../../scripts/acceptance/control-coverage.cjs");
const {
  consolidate,
} = require("../../scripts/acceptance/control-consolidation.cjs");

const root = path.resolve(__dirname, "../..");
const index = inspect(root);
const site = index.sites.find(
  (s) =>
    s.id.startsWith("privacy.js:") &&
    s.name === "Download JSON" &&
    s.owner === "reviewFile",
);
function sample(test, network, patch = {}) {
  const stack = [site.id];
  return {
    worker: {
      version: 2,
      signature: index.signature,
      webSignature: index.webSignature,
      test,
      testHash: createHash("sha256")
        .update(fs.readFileSync(path.join(root, test)))
        .digest("hex"),
      pages: 1,
      samples: 1,
      errors: [],
      workerExit: 0,
      executed: {},
      bindings: [{ stack, state: "enabled" }],
      events: [
        { kind: "click", trusted: true, disabled: false, stack, count: 1 },
      ],
      network: network.map(([status, editor]) => ({
        route: "/admin",
        action: "activity",
        status,
        stack: editor ? stack : [],
      })),
      ...patch,
    },
  };
}
const file = "tests/browser/privacy-controls.cjs";
test("consolidation requires the editor frame and success on the same eligible request", () => {
  const first = sample(file, [
    [409, true],
    [200, false],
    ["interrupted", true],
  ]);
  const failed = sample("tests/browser/admin.cjs", [[200, true]], {
    workerExit: 1,
  });
  const result = consolidate(index, [first, failed]);
  assert.equal(result.summary.confirmed, 0);
  assert.equal(result.summary.direct, 1);
  assert.equal(result.summary.excluded, 1);
  assert.equal(result.complete, false);
  assert.match(result.files["gaps.tsv"], /operation\t\/admin\tactivity\n/);
  const fixed = sample("tests/browser/admin.cjs", [[200, true]]);
  const after = consolidate(index, [first, failed, fixed]);
  assert.equal(after.summary.confirmed, 1);
  assert.equal(after.summary.direct, 1);
  assert.doesNotMatch(
    after.files["gaps.tsv"],
    /operation\t\/admin\tactivity\n/,
  );
  const row = after.files["responses.tsv"]
    .split("\n")
    .find((line) => line.startsWith("/admin\tactivity\t"));
  assert.equal(row.split("\t").at(-1), fixed.worker.test);
  assert.equal(after.complete, false);
});
test("a changed GUI or test cannot be combined with qualifying traces", () => {
  const good = sample(file, [[201, true]]);
  for (const patch of [
    { signature: "wrong" },
    { testHash: "stale" },
    { webSignature: "other" },
  ])
    assert.throws(
      () => consolidate(index, [good, sample(file, [], patch)]),
      /stale/,
    );
  assert.throws(() => consolidate(index, []), /trace/);
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../docs/evidence/seven")) ? test : test.skip)("the published control survey accounts for every location and operation using eligible workers", () => {
  const dir = path.join(root, "docs/evidence/seven/consolidated-controls");
  const summary = JSON.parse(
    fs.readFileSync(path.join(dir, "summary.json"), "utf8"),
  );
  const read = (name) =>
    fs
      .readFileSync(path.join(dir, name + ".tsv"), "utf8")
      .trimEnd()
      .split("\n")
      .slice(1)
      .map((line) => line.split("\t"));
  const workers = read("workers"),
    controls = read("controls"),
    operations = read("responses"),
    routes = read("routes");
  const eligible = new Set(
    workers
      .filter((row) => row[6] === "true" && row[4] === "0" && row[5] === "—")
      .map((row) => row[0]),
  );
  assert.equal(workers.length, summary.workers);
  assert.equal(
    workers.filter((row) => row[6] === "false").length,
    summary.excluded,
  );
  assert.equal(new Set(controls.map((row) => row[0])).size, summary.primary);
  assert.equal(controls.length, 2079);
  assert.equal(controls.length, summary.direct + summary.indirect);
  assert.equal(summary.pending, 0);
  for (const [, , method, result, files] of controls) {
    assert.ok(
      ["direct", "indirect"].includes(method) && result && result !== "pending",
    );
    for (const f of files.split(", ")) assert.ok(eligible.has(f), f);
  }
  assert.equal(routes.length, 42);
  assert.deepEqual(
    new Set(operations.map((row) => row[0])),
    new Set(routes.map((row) => row[0])),
  );
  assert.equal(operations.length, 241);
  assert.equal(operations.length, summary.confirmed);
  assert.equal(read("gaps").length, 0);
  const seen = new Set();
  const outcomes = read("outcomes");
  for (const [i, row] of operations.entries()) {
    const key = row.slice(0, 2).join(" ");
    assert.ok(!seen.has(key) && Number(row[3]) > 0);
    seen.add(key);
    const [route, action, effect, , editor, rejected, unknown] = outcomes[i];
    assert.deepEqual(row.slice(0, 6), [
      route,
      action,
      effect,
      editor,
      rejected,
      unknown,
    ]);
    for (const file of row[6].split("; ")) assert.ok(eligible.has(file), file);
  }
});

// Maintainer-only assertion. The public tree excludes private evidence.
(require("node:fs").existsSync(require("node:path").resolve(__dirname, "../../scripts/register.cjs")) ? test : test.skip)("register publishes the verified control inventory with the original failed attempts retained", () => {
  const section = require("../../scripts/register.cjs")
    .readRegister()
    .rows.find((row) => row.id === "K23");
  const criterion = section.criteria.find((c) => c.id === "K23.06");
  assert.equal(criterion.status, "Met");
  assert.equal(section.status, "Met");
  assert.match(section.evidence, /seven\/consolidated-controls\/README\.md/);
  const read = (name) =>
    fs
      .readFileSync(
        path.join(
          root,
          "docs/evidence/seven/consolidated-controls",
          name + ".tsv",
        ),
        "utf8",
      )
      .trimEnd()
      .split("\n")
      .slice(1)
      .map((line) => line.split("\t"));
  const runs = read("attempts");
  const failures = runs.filter((row) => row[2] !== "0");
  const passed = runs.filter((row) => row[2] === "0");
  assert.equal(failures.length, 4);
  assert.equal(passed.length, 234);
  assert.equal(
    passed.reduce((total, row) => total + Number(row[4]), 0),
    1187,
  );
  assert.equal(new Set(passed.map((row) => row[1])).size, passed.length);
  for (const failure of failures) {
    const repeat = passed.find((row) => row[1] === failure[1]);
    assert.equal(repeat[3], failure[3]);
    assert.notEqual(repeat[7], failure[7]);
  }
  assert.deepEqual(
    read("repeats")
      .map((row) => row[0])
      .sort(),
    failures.map((row) => row[1]).sort(),
  );
});
