const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { inspect } = require("../../scripts/acceptance/control-coverage.cjs");
const { engine } = require("../../scripts/acceptance/control-indirect.cjs");

const root = path.resolve(__dirname, "../..");
const sha = (v) => createHash("sha256").update(v).digest("hex");
const index = inspect(root);
const file = "tests/browser/privacy-controls.cjs";
const button = index.sites.find(
  (s) => s.id.startsWith("privacy.js:") && s.owner === "reviewFile" && s.name === "Download JSON",
);
function sample(site, kind, patch = {}) {
  const stack = [site.id];
  return {
    version: 2,
    signature: index.signature,
    webSignature: index.webSignature,
    test: file,
    testHash: sha(fs.readFileSync(path.join(root, file))),
    workerExit: 0,
    errors: [],
    pages: 1,
    samples: 1,
    network: [],
    executed: {},
    events: [{ kind, trusted: true, disabled: false, count: 1, stack }],
    bindings: [{ stack, state: "enabled" }],
    ...patch,
  };
}
test("a keydown on a focused Cancel or Download button does not prove activation", () => {
  const { report } = require("../../scripts/acceptance/control-activation.cjs");
  const focused = sample(button, "keydown");
  const activated = sample(button, "click");
  const wrongScope = [
    focused,
    { ...activated, workerExit: 1 },
    { ...activated, bindings: [] },
    { ...activated, events: [{ ...activated.events[0], disabled: true }] },
    { ...activated, events: [{ ...activated.events[0], trusted: false }] },
  ];
  const outcome = report(
    index,
    wrongScope.map((worker) => ({ worker })),
  );
  assert.equal(outcome.counts.direct, 0);
  assert.equal(outcome.counts.pending, outcome.counts.primary);
  assert.equal(outcome.rows.find((r) => r.site === button.id).result, "pending");
});
test("an event cannot borrow the enabled state of a different caller of the same helper", () => {
  const { report } = require("../../scripts/acceptance/control-activation.cjs");
  const callers = index.sites.filter((s) => s.primary && s.kind === "button" && s.id !== button.id);
  const worker = sample(button, "click");
  const target = [button.id, callers[0].id];
  worker.events[0].stack = target;
  worker.bindings = [
    { stack: target, state: "hidden" },
    { stack: [button.id, callers[1].id], state: "enabled" },
  ];
  assert.equal(report(index, [{ worker }]).counts.direct, 0);
  worker.bindings[0].state = "enabled";
  assert.equal(report(index, [{ worker }]).counts.direct, 1);
});
test("one activated button and its verified download cover two distinct declarations once", () => {
  const { report } = require("../../scripts/acceptance/control-activation.cjs");
  const worker = sample(button, "click");
  const receipt = {
    version: 1,
    engine: engine(root),
    worker: sha(JSON.stringify(worker)),
    proofs: ["privacy-json"],
  };
  const outcome = report(index, [
    { worker, receipt },
    { worker, receipt },
  ]);
  assert.equal(outcome.counts.direct, 1);
  assert.equal(outcome.counts.indirect, 1);
  assert.equal(outcome.counts.pending, outcome.counts.primary - 2);
  assert.throws(() => report(index, [{ worker: { ...worker, testHash: "stale" }, receipt }]));
  assert.throws(() => report(index, [{ worker, receipt: { ...receipt, engine: "stale" } }]));
});
test("access preview needs a verified reset from its own time input, not a click on the container", () => {
  const { report } = require("../../scripts/acceptance/control-activation.cjs");
  const sites = index.sites.filter((s) => s.id.startsWith("domain.js:") && s.owner === "preview");
  const at = sites.find((s) => s.name === "at");
  const container = sites.find((s) => s.kind === "div");
  const test = "tests/browser/domain-controls.cjs";
  const owner = { test, testHash: sha(fs.readFileSync(path.join(root, test))) };
  const outcome = (worker, assertReset = true) => {
    const receipt = assertReset
      ? { version: 1, engine: engine(root), worker: sha(JSON.stringify(worker)), proofs: ["access-preview-reset"] }
      : undefined;
    return report(index, [{ worker, receipt }]).rows.find((row) => row.site === container.id);
  };
  const edit = sample(at, "input", owner);
  assert.equal(outcome(edit, false).method, "pending");
  assert.equal(outcome(sample(container, "click", owner), false).method, "pending");
  assert.equal(outcome(edit).method, "indirect");
  assert.throws(() => outcome(sample(at, "click", owner)), /indirect/);
  assert.throws(() => outcome(sample(at, "input")), /indirect/);
  assert.throws(() => outcome(sample(sites.find((s) => s.name === "grants"), "input", owner)), /indirect/);
});

test("field edits require a value event and structural forms require their scoped assertions", () => {
  const { report } = require("../../scripts/acceptance/control-activation.cjs");
  const fields = index.sites.filter((s) => s.primary && s.kind === "input" && s.effect === "field read");
  const form = index.sites.find(
    (s) => s.id.startsWith("admin.js:") && s.owner === "confirmChange" && s.kind === "form",
  );
  const workers = [sample(fields[0], "click"), sample(fields[1], "input"), sample(form, "submit")];
  const outcome = report(
    index,
    workers.map((worker) => ({ worker })),
  );
  assert.equal(outcome.counts.direct, 1);
  assert.equal(outcome.counts.indirect, 0);
  assert.equal(outcome.rows.find((r) => r.site === fields[1].id).result, "input");
});

test("a hidden file picker needs a trusted value event from that worker", () => {
  const { report } = require("../../scripts/acceptance/control-activation.cjs");
  const chooser = index.sites.find((s) => s.id === "index.html:upload");
  const stack = [chooser.id];
  const selected = sample(chooser, "change", { bindings: [{ stack, state: "hidden" }] });
  const hiddenClick = sample(chooser, "click", { bindings: selected.bindings });
  const unrelated = sample(chooser, "change", { bindings: [] });
  const button = index.sites.find((s) => s.primary && s.kind === "button");
  const inactive = sample(button, "click", { bindings: [{ stack: [button.id], state: "hidden" }] });
  const run = (...workers) =>
    report(
      index,
      workers.map((worker) => ({ worker })),
    );
  assert.equal(run(hiddenClick, unrelated, inactive).counts.direct, 0);
  const active = run(hiddenClick, selected, unrelated, inactive);
  assert.equal(active.counts.direct, 1);
  assert.equal(active.rows.find((r) => r.site === chooser.id).result, "file selection");
});
