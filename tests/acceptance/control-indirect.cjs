const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { inspect, reconcile } = require("../../scripts/acceptance/control-coverage.cjs");
const root = path.resolve(__dirname, "../..");
const sha = (value) => createHash("sha256").update(value).digest("hex");
let cached;
const index = () => (cached ||= inspect(root));

test("indirect inventory keeps all direct sites and identifies hidden, structural, native and scripted paths", () => {
  const { catalog } = require("../../scripts/acceptance/control-indirect.cjs");
  const direct = index();
  const sizes = direct.sites.map((r) => [r.id, r.primary, r.internal]);
  const indirect = catalog(direct);
  const ids = (kind) => indirect.filter((s) => s.kind === kind).map((s) => s.id);
  assert.equal(ids("download").length, 12);
  for (const file of ["app.js", "architecture-export.mjs", "ui.js", "oidc-access.js"])
    assert.ok(ids("download").some((id) => id.startsWith(file + ":")));
  assert.equal(ids("chooser").length, 8);
  assert.ok(ids("mirror").some((id) => id.startsWith("schema.js:")));
  assert.ok(ids("stylesheet").some((id) => id.startsWith("go-workspace.js:")));
  assert.deepEqual(
    ids("structural form")
      .map((id) => id.split(":")[0])
      .sort(),
    ["admin.js", "data.js"],
  );
  assert.equal(
    ids("form").length + ids("structural form").length,
    direct.sites.filter((s) => s.kind === "form").length,
  );
  assert.ok(ids("label").length > 300);
  assert.ok(ids("scripted click").length > 45);
  assert.ok(ids("requestSubmit").some((id) => id.startsWith("schema.js:")));
  assert.equal(indirect.find((row) => row.kind === "requestSubmit").owner, "fieldDialog");
  assert.ok(ids("delegation").some((id) => id === "index.html:upload"));
  const copy = {
    ...direct,
    sites: direct.sites.map((site) => ({
      ...site,
      functions: site.owner === "settings" && site.kind === "form" ? [] : site.functions,
    })),
  };
  assert.ok(
    !catalog(copy).some((s) => s.kind === "structural form" && s.id.startsWith("data.js:")),
    "an unrecognized form handler needs review",
  );
  assert.deepEqual(
    direct.sites.map((r) => [r.id, r.primary, r.internal]),
    sizes,
  );
});

function observation(direct, test, stack) {
  return {
    version: 2,
    signature: direct.signature,
    webSignature: direct.webSignature,
    test,
    testHash: sha(fs.readFileSync(path.join(root, test))),
    workerExit: 0,
    errors: [],
    pages: 1,
    samples: 1,
    events: [{ kind: "click", trusted: true, disabled: false, count: 1, stack }],
    bindings: [{ stack, state: "enabled" }],
    network: [],
    executed: {},
  };
}

test("only a passing same-source worker with a scoped assertion and trusted trigger may confirm an indirect path", () => {
  const { engine, checked, catalog } = require("../../scripts/acceptance/control-indirect.cjs");
  const direct = index();
  const site = direct.sites.find(
    (s) => s.id.startsWith("privacy.js:") && s.owner === "reviewFile" && s.name === "Download JSON",
  );
  const sample = observation(direct, "tests/browser/privacy-controls.cjs", [site.id]);
  const [event] = sample.events;
  const plain = reconcile(direct, [sample]);
  const receipt = (worker) => ({
    version: 1,
    worker: sha(JSON.stringify(worker)),
    engine: engine(root),
    proofs: ["privacy-json"],
  });
  const witness = receipt(sample);
  const inventory = catalog(direct);
  const verify = (worker = sample, entry = witness) => checked(direct, worker, entry, inventory);
  assert.deepEqual(checked(direct, sample), []);
  const proof = verify();
  assert.equal(proof.length, 1);
  assert.equal(proof[0].trigger, site.id);
  assert.ok(proof[0].target.startsWith("ui.js:"));
  assert.deepEqual(reconcile(direct, [sample]).summary, plain.summary);
  for (const data of [
    { events: [] },
    { workerExit: 1 },
    { errors: ["functions"] },
    { signature: "different" },
    { events: [{ ...event, trusted: false }] },
    { events: [{ ...event, disabled: true }] },
    { bindings: [{ stack: event.stack, state: "hidden" }] },
    { events: [{ ...event, kind: "input" }] },
    { pages: 0 },
  ]) {
    const worker = { ...sample, ...data };
    assert.throws(() => verify(worker, receipt(worker)), /stale|indirect/i);
  }
  for (const invalid of [
    { proofs: ["unknown"] },
    { proofs: ["privacy-json", "privacy-json"] },
    { proofs: ["architecture-svg"] },
    { worker: "unexpected" },
    { engine: "previous" },
    { version: 2 },
    { payload: "must not appear" },
  ]) {
    assert.throws(() => verify(sample, { ...witness, ...invalid }), /indirect/i);
  }
});

test("a narrow Cancel cannot prove the wide review form in the same worker", () => {
  const { engine, checked, catalog } = require("../../scripts/acceptance/control-indirect.cjs");
  const direct = index();
  const inventory = catalog(direct);
  const form = inventory.find((s) => s.kind === "structural form" && s.owner === "confirmChange");
  const cancel = direct.sites.find((s) => s.owner === "confirmChange" && s.name === "[cancelText]");
  const wide = ["admin.js:1:1", "tenant-transfer.js:1:1"];
  const narrow = observation(direct, "tests/browser/admin-tenant-actions.cjs", [
    cancel.id,
    "admin.js:1:1",
    "admin.js:2:1",
  ]);
  const trigger = [cancel.id, ...wide];
  const mounted = [
    ...narrow.bindings,
    { stack: trigger, state: "enabled" },
    { stack: [form.id, ...wide], state: "enabled" },
  ];
  const event = { ...narrow.events[0], stack: trigger };
  function verify(worker) {
    const receipt = {
      version: 1,
      worker: sha(JSON.stringify(worker)),
      engine: engine(root),
      proofs: ["review-enter"],
    };
    return checked(direct, worker, receipt, inventory);
  }
  const review = { ...narrow, bindings: mounted, events: [...narrow.events, event] };
  assert.equal(verify(review)[0].target, form.id);
  assert.throws(() => verify(narrow), /indirect/);
  assert.throws(() => verify({ ...narrow, bindings: mounted }), /indirect/);
  assert.throws(() => verify({ ...review, bindings: mounted.slice(0, 2) }), /indirect/);
  for (const i of [1, 2]) {
    const bindings = mounted.map((binding, j) => (i === j ? { ...binding, state: "hidden" } : binding));
    assert.throws(() => verify({ ...review, bindings }), /indirect/);
  }
  for (const patch of [{ disabled: true }, { trusted: false }, { kind: "keydown" }])
    assert.throws(
      () => verify({ ...review, events: [...narrow.events, { ...event, ...patch }] }),
      /indirect/,
    );
});

test("indirect files are optional for older traces and must pair by file and digest", (t) => {
  const { read } = require("../../scripts/acceptance/control-indirect.cjs");
  const { confirm, save } = require("../../scripts/acceptance/control-receipt.cjs");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kp-asserted-actions-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const prior = process.env.KP_CONTROL_EVIDENCE;
  process.env.KP_CONTROL_EVIDENCE = directory;
  t.after(() => {
    if (prior === undefined) delete process.env.KP_CONTROL_EVIDENCE;
    else process.env.KP_CONTROL_EVIDENCE = prior;
  });
  const sample = { workerExit: 0, errors: [] };
  const name = "worker.json";
  fs.writeFileSync(path.join(directory, name), JSON.stringify(sample));
  assert.equal(read(directory)[0].receipt, undefined);
  assert.throws(() => confirm("private fixture memo"), /invalid indirect/i);
  // A hermetic service fixture replaces process.env for the action. Only
  // the observer needs to know the original output directory, at exit.
  delete process.env.KP_CONTROL_EVIDENCE;
  confirm("privacy-json");
  process.env.KP_CONTROL_EVIDENCE = directory;
  save(directory, name, { workerExit: 1, errors: [] });
  save(directory, name, { workerExit: 0, errors: ["functions"] });
  assert.equal(read(directory)[0].receipt, undefined);
  save(directory, name, sample);
  const { receipt } = read(directory)[0];
  assert.equal(receipt.worker, sha(JSON.stringify(sample)));
  assert.deepEqual(receipt.proofs, ["privacy-json"]);
  assert.throws(() => save(directory, name, sample), /EEXIST/);
  const target = path.join(directory, "indirect", name);
  fs.renameSync(target, target + ".other.json");
  assert.throws(() => read(directory), /indirect/i);
  fs.rmSync(target + ".other.json");
  fs.symlinkSync(path.join(directory, name), target);
  assert.throws(() => read(directory), /indirect/i);
});
