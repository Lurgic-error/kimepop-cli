const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function load(name) {
  return JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../examples/regulatory", name + ".json"), "utf8"),
  );
}

test("the saved designs and fixture builders resolve to their original owners", async () => {
  const { plan } = await import("../../gui/web/design.mjs");
  const { pilot, scale } = await import("../../examples/regulatory/design.mjs");
  for (const design of [
    pilot(),
    scale(),
    ...[
      "inventory",
      "http-scenario.kimepop",
      "reconciled.kimepop",
      "delegated.kimepop",
      "rates-v1.kimepop",
      "rates-v2.kimepop",
    ].map(load),
  ]) {
    const owners = (d) => d.modules.map((m) => [m.service || d.name, m.name]).sort();
    const original = owners(design);
    const input = JSON.stringify(design);
    assert.deepEqual(owners(plan(design)), original);
    assert.equal(JSON.stringify(design), input, "preview must preserve the input draft");
  }
});

test("a saved release cannot substitute another owner or unrelated register", async () => {
  const { plan } = await import("../../gui/web/design.mjs");
  for (const binding of [
    { module: "receipt" },
    { provider: "alerts" },
    { collection: "receipts" },
    { provider: "casework" },
  ]) {
    const d = load("delegated.kimepop");
    Object.assign(d.modules.find((m) => m.name === "submission").behavior.release.delegation, binding);
    assert.throws(() => plan(d), /delegation register/);
  }
});

test("the saved tier schedule rejects malformed operands, thresholds and runtime changes", async () => {
  const { plan } = await import("../../gui/web/design.mjs");
  const cases = [
    [(v) => (v.rate.currency = "xyz"), /currency/],
    [(v) => (v.rate.unit = "invalid"), /unit/],
    [(v) => (v.rate.effective = "2026-02-29"), /date/],
    [(v) => (v.rate.bands[0].from = "5"), /starting at zero/],
    [(v) => (v.rate.bands[1].from = "0.00000000"), /increasing/],
    [(v) => (v.rate.bands[0].bps = 10001), /basis points/],
    [(v) => (v.args[2] = v.args[1]), /distinct/],
    [(v) => (v.version = 0), /formula/],
    [(v, d) => (d.runtime = "node"), /Go service/],
    [(v) => (v.rate.tolerance = "0.01"), /formula/],
    [
      (v) => {
        v.rate.tolerance = "-1";
        v.args.push("amount");
      },
      /difference/,
    ],
    [
      (v) => {
        v.rate.tolerance = "0";
        v.args.push("amount");
      },
      /distinct/,
    ],
    [(v) => (v.rate.unknown = 1), /currency/],
  ];
  for (const [change, message] of cases) {
    const d = load("rates-v2.kimepop");
    change(d.modules[0].behavior.computed.charge, d);
    assert.throws(() => plan(d), message);
  }
});

test("release policy rejects a weakened proof requirement, malformed limits and formats", async () => {
  const { plan } = await import("../../gui/web/design.mjs");
  const d = load("delegated.kimepop"),
    release = d.modules[0].behavior.release;
  const document = { formats: ["txt"], maxKiB: 7680, scan: true, signature: true };
  release.document = document;
  assert.deepEqual(plan(d).modules[0].behavior.release.document, document);
  for (const value of [
    { formats: [] },
    { formats: ["txt", "txt"] },
    { formats: ["exe"] },
    { maxKiB: 0 },
    { maxKiB: 8193 },
    { signature: "false" },
    { scan: null },
    { key: "input" },
  ]) {
    release.document = { ...document, ...value };
    assert.throws(() => plan(d), /document/i);
  }
});

test("HTTP scenarios are confined to the owning service and supported test actors", async () => {
  const { plan } = await import("../../gui/web/design.mjs");
  const input = load("http-scenario.kimepop");
  plan(input);
  for (const invalid of [
    { command: "issue" },
    { command: "missing" },
    { command: "receipt.create" },
    { status: "cancelled" },
    { code: 500 },
    { actor: "admin" },
    { url: "https://example.invalid" },
  ]) {
    const design = structuredClone(input);
    Object.assign(design.modules[0].behavior.scenarios[1].requests[0], invalid);
    assert.throws(() => plan(design), /request 1/);
  }
  for (const requests of [[], null, Array(17).fill({})]) {
    const design = structuredClone(input);
    design.modules[0].behavior.scenarios[1].requests = requests;
    assert.throws(() => plan(design), /1 to 16/);
  }
});

test("shared registers reject general updates and managed files before generating", async () => {
  const { supportsRegister, validateBehavior } = await import("../../gui/web/domain.mjs");
  const { plan } = await import("../../gui/web/design.mjs");
  const { field } = await import("../../gui/web/design.mjs");
  for (const mutate of [
    (m) => m.behavior.actions.push("update"),
    (m) => (m.fields[0] = field(m.fields[0].name, "document")),
    (m) => m.behavior.actions.splice(m.behavior.actions.indexOf("find"), 1),
  ]) {
    const d = load("http-scenario.kimepop");
    const m = d.modules.find((m) => m.name === "mandate");
    assert.equal(m.behavior.recordScope, "register");
    mutate(m);
    assert.equal(supportsRegister(m), false);
    assert.throws(() => validateBehavior(m, "go:sqlite"), /shared register/i);
    assert.throws(() => plan(d), /register/i);
  }
});

test("replay windows are bounded and never used for a delegated issue", async () => {
  const { plan } = await import("../../gui/web/design.mjs");
  const design = load("http-scenario.kimepop");
  const actions = design.modules[0].behavior.customActions;
  assert.equal(plan(design).modules[0].behavior.customActions.submit.replaySeconds, 600);
  for (const invalid of [-1, 0, 0.1, 86401, "300", null]) {
    actions.submit.replaySeconds = invalid;
    assert.throws(() => plan(design), /86,400/);
  }
  actions.submit.replaySeconds = 600;
  actions.issue.replaySeconds = 600;
  assert.throws(() => plan(design), /non-delegated/);
});
