const test = require("node:test");
const assert = require("node:assert/strict");
const { parseFieldsFlag, normalizeSpec } = require("../../utils/spec");

test("scoped series validate references irrespective of declaration order and protect a public immutable target", async () => {
  const { starter, field, readDesign, plan, nodeDatabases } = await import("../../gui/web/design.mjs");
  const { applyOptions } = await import("../../gui/web/field-options.mjs");
  for (const runtime of ["node", "go"])
    for (const driver of Object.keys(nodeDatabases))
      for (const reverse of [true, false]) {
        const d = starter();
        d.runtime = runtime;
        d.database = d.nodeDatabase = driver;
        const m = d.modules[0];
        const format = "INV-{scope}-{fiscalYear}-{number}";
        const serial = {
          ...field("serial", "sequence"),
          options: { format, scope: "branch", start: 9, width: 6, fiscalMonth: 7 },
          numbering: { gapless: true, reserveUntil: "active" },
        };
        const branch = { ...field("branch", "enum", true), arg: "HQ,EA", options: { updatable: false } };
        m.fields = reverse ? [serial, branch] : [branch, serial];
        if (runtime === "go")
          for (const other of ["oracle", "sqlserver"])
            assert.throws(() => plan({ ...d, database: other }), /sequence/i);
        const prepared = plan(readDesign(JSON.stringify(d))).modules.find((x) => x.name === "product");
        const fields = parseFieldsFlag(prepared.fields);
        applyOptions(fields, JSON.stringify(prepared.options));
        assert.equal(fields.branch.immutable, true);
        assert.equal(fields.serial.numbering.scope, "branch");
        normalizeSpec({ name: "product", statuses: m.statuses, fields });
        for (const change of [
          { required: false },
          { options: {} },
          { type: "number" },
          { array: true },
          { arg: "HQ,not valid" },
        ]) {
          const prior = { ...branch };
          Object.assign(branch, change);
          assert.throws(() => plan(d), /scope|comma-separated values/i);
          Object.assign(branch, prior);
        }
        for (const bad of [
          { scope: "missing", format },
          { scope: "branch", format: "INV-{number}" },
          { format },
        ]) {
          serial.options = bad;
          assert.throws(() => plan(d), /scope/i);
        }
      }
  for (const extra of [
    {},
    { minLength: 65 },
    { default: "invalid code" },
    { readPermission: "sales:view" },
    { inputOnly: true },
    { immutable: false, updatable: true },
    { required: false },
    { array: true },
    { internal: true },
  ]) {
    const fields = {
      serial: { type: "sequence" },
      branch: { type: "string", required: true, updatable: false, ...extra },
    };
    const change = () =>
      applyOptions(fields, JSON.stringify({ serial: { scope: "branch", format: "{scope}-{number}" } }));
    if (Object.keys(extra).length) assert.throws(change, /scope/i);
    else change();
  }
});
test("Node generator preserves scope immutability and validators in serialized specs", async () => {
  const { specFileBody } = require("../../utils/spec");
  const { applyOptions } = await import("../../gui/web/field-options.mjs");
  const fields = parseFieldsFlag("serial:sequence,branch:string!");
  applyOptions(
    fields,
    JSON.stringify({
      serial: { scope: "branch", format: "INV-{scope}-{number}" },
      branch: { updatable: false, pattern: "^[A-Z0-9_-]+$" },
    }),
  );
  const saved = specFileBody(normalizeSpec({ name: "product", fields }));
  assert.equal(saved.fields.branch.pattern, "^[A-Z0-9_-]+$");
  assert.equal(saved.fields.branch.immutable, true);
  assert.equal(normalizeSpec(saved).fields.find((f) => f.name === "serial").numbering.scope, "branch");
});

const { runScopeCase } = require("../../scripts/gui-live/scopes.cjs");
for (const runtime of ["node", ...(process.env.KIMEPOP_GO ? ["go"] : [])]) {
  test(
    runtime +
      " projects retain scoped numbering on every supported profile and require compatible runtime files",
    (t) => runScopeCase(t, runtime, ["sqlite", "postgres", "mysql", "mongodb"]),
  );
}
test("generated examples satisfy each built-in validator without replacing an authored fixture", async () => {
  const { patterns } = await import("../../gui/web/field-options.mjs");
  const { normalizeField } = require("../../utils/spec");
  for (const pattern of Object.keys(patterns).filter(Boolean)) {
    const sample = normalizeField("branch", { type: "string", pattern, minLength: 3, maxLength: 4 });
    assert.match(sample.example, new RegExp(pattern));
    assert.ok(sample.example.length >= 3 && sample.example.length <= 4);
  }
  assert.equal(
    normalizeField("branch", { type: "string", pattern: "^[A-Z0-9_-]+$", example: "HQ" }).example,
    "HQ",
  );
  assert.match(
    normalizeField("branch", { type: "string", required: true, immutable: true, updatable: false }).example,
    /^[A-Za-z0-9_-]{1,64}$/,
  );
});
