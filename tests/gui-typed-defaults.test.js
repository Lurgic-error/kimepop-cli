const test = require("node:test");
const assert = require("node:assert/strict");

test("typed defaults and exact bounds match the generated field contracts", async () => {
  const { validateOptions } = await import("../gui/web/field-options.mjs");
  for (const [type, good, bad] of [
    ["country", "TZ", "ZZ"],
    ["currency", "TZS", "QQQ"],
    ["timeOnly", "16:42:00", "25:20:00"],
    ["bigInteger", "9007199254740993", 9007199254740993],
    ["duration", "1h30m", "one hour"],
    ["dateOnly", "2024-02-29", "2025-02-29"],
    ["phone", "+255700000000", "00"],
    ["timestamp", "2024-02-29T16:00:00Z", "2025-02-29T16:00:00Z"],
    ["uuid", "f34fc065-f147-4d38-b92f-308bdb020aaf", "123"],
    ["url", "https://example.org", "javascript:alert(0)"],
    ["decimal", "13.05", "13.1"],
    ["percentage", "99.99", "110.00"],
    ["money", { amount: "10.25", currency: "TZS" }, { amount: "10", currency: "TZS" }],
    ["quantity", { value: "10.25", unit: "kg" }, { value: "10.25", unit: "" }],
  ]) {
    const check = (value, opts = {}) =>
      validateOptions({ type, arg: "12,2", options: { default: value, ...opts } });
    assert.doesNotThrow(() => check(good), type);
    assert.throws(() => check(bad), type);
    assert.throws(() => check(good, { unique: true }), type);
  }
  const check = (options) => validateOptions({ type: "decimal", arg: "24,2", options });
  const valid = {
    default: "9007199254740993.35",
    minExact: "9007199254740993.34",
    maxExact: "9007199254740993.36",
  };
  check(valid);
  for (const patch of [
    { default: "9007199254740993.33" },
    { minExact: 1 },
    { maxExact: "9007199254740993.33" },
    { minExact: "-0.00" },
  ])
    assert.throws(() => check({ ...valid, ...patch }));
  assert.throws(() =>
    validateOptions({ type: "dateOnly", options: { dynamicDefault: "today", default: "2024-02-29" } }),
  );
});

test("number reservations follow the configured workflow start", async () => {
  const { starter, field, plan } = await import("../gui/web/design.mjs");
  const d = starter(),
    m = d.modules[0];
  m.statuses = ["review", "draft", "approved", "archived"];
  m.behavior = { initialStatus: "draft" };
  const serial = {
    ...field("serial", "sequence"),
    numbering: { reserveUntil: "review", voidOn: "approved" },
  };
  m.fields.push(serial);
  assert.doesNotThrow(() => plan(d));
  serial.numbering.reserveUntil = "draft";
  assert.throws(() => plan(d), /initial/);
  serial.numbering = { voidOn: "draft" };
  assert.throws(() => plan(d), /initial/);
});
test("conditional visibility and copied fields retain their defaults exclusively in source", async (t) => {
  const fs = require("node:fs"),
    path = require("node:path");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-visible-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), JSON.stringify(content));
  };
  file("kimepop.json", { name: "sales", database: "sqlite" });
  file(".kimepop/state.json", {});
  file("internal/modules/shop/shop.spec.json", {
    fields: {
      privateRate: {
        type: "money",
        default: { amount: "8.01", currency: "USD" },
        precision: 12,
        scale: 2,
        visibleWhen: { field: "approved", eq: true },
      },
      copied: { type: "string", copyOf: "item.name", default: "copied-value" },
      approved: { type: "boolean", default: false },
    },
  });
  const workspace = require("../gui/project")(dir, ["unused"]);
  const { revision, design } = workspace.read();
  const [privateRate, copied, approved] = design.modules[0].fields;
  assert.equal(privateRate.options?.default, undefined);
  assert.equal(copied.options?.default, undefined);
  assert.equal(approved.options.default, false);
  privateRate.options = { default: { amount: "4.01", currency: "USD" } };
  await assert.rejects(workspace.review(revision, design), /source spec/);
});
