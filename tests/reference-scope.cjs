const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {
  loadJSON,
  countEvidence,
  confirmScenarios,
  domainOf,
  applyDomainRegister,
  verifiedDesign,
} = require("../scripts/gui-live/reference-model.cjs");

test("the reference domain register leaves pilot modules and runtime calls alone", () => {
  const a = {
    services: [{ name: "root", domains: [] }, { name: "suite", domains: ["AC", "CRM"] }],
    resources: [{ name: "entry", service: "root" }, { name: "crmEntry", service: "suite" }],
    integrations: [],
  };
  for (const bad of [new Map(), new Map([["crmEntry", "Missing"]])])
    assert.throws(() => applyDomainRegister(a, "root", bad), /registered domain/);
  applyDomainRegister(a, "root", new Map([["crmEntry", "CRM"]]));
  assert.deepEqual(a.resources[0], { name: "entry", service: "root" });
  assert.equal(a.resources[1].logicalDomain, "CRM");
  assert.deepEqual(a.integrations, []);
});

test("a short domain prefix cannot absorb an unrelated longer prefix in the same deployment", () => {
  const domains = [
    ["A", "Short", 1],
    ["ABC", "Long", 1],
    ["B", "Second", 2],
  ];
  assert.equal(domainOf("abcRecord", domains, 1), "ABC");
  assert.equal(domainOf("aRecord", domains, 1), "A");
  assert.throws(() => domainOf("abcRecord", domains, 2));
  assert.throws(() => domainOf("otherRecord", domains, 1));
  assert.throws(() => domainOf("abcRecord", [...domains, domains[1]], 1));
});

test("the benchmark rejects a changed operation, duplicated evidence, a missing denial or an extra endpoint", () => {
  const op = { id: "select", key: "GET /select" };
  const response = { "GET /select": { 200: 1, 401: 2, 403: 3 } };
  const row = {
    Method: "GET",
    Route: "/select",
    Operation: "select",
    Case: "one",
    Expected: 200,
    Actual: 200,
    Verdict: "Pass",
  };
  assert.equal(countEvidence([op], response), 6);
  assert.equal(confirmScenarios([op], [row]), 1);
  assert.throws(() => confirmScenarios([op], [row, row]));
  for (const alter of [{ Operation: "forgotten" }, { Actual: 201 }, { Route: "/wrong" }, { Verdict: "Fail" }])
    assert.throws(() => confirmScenarios([op], [{ ...row, ...alter }]));
  for (const bad of [
    { ...response, other: response[op.key] },
    {},
    { "GET /select": { 200: 1, 401: 1, 403: 0 } },
    { "GET /select": { 200: -1, 401: 1, 403: 1 } },
  ])
    assert.throws(() => countEvidence([op], bad));
});

test("the read-only projector rejects links and extra data, including credential-like defaults", async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-projection-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "design.json"), "{}");
  fs.symlinkSync(path.join(dir, "design.json"), path.join(dir, "alias.json"));
  fs.symlinkSync(dir, path.join(dir, "again"));
  const read = loadJSON(dir);
  assert.deepEqual(read("design.json"), {});
  for (const file of ["../design.json", "alias.json", "again/design.json", "/design.json"])
    assert.throws(() => read(file));
  const { starter } = await import("../gui/web/design.mjs");
  const valid = starter();
  const original = structuredClone(valid);
  valid.modules[0].lockedViews = ["endpoints"];
  const copy = verifiedDesign(valid);
  assert.deepEqual(copy.modules[0].lockedViews, ["endpoints"]);
  assert.deepEqual(original.modules[0].fields, copy.modules[0].fields);
  assert.throws(() => verifiedDesign({ ...valid, environment: {} }));
  valid.modules[0].fields[0].options = { default: "test" };
  assert.throws(() => verifiedDesign(valid));
});
