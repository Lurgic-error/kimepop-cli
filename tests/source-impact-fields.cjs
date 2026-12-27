const test = require("node:test");
const assert = require("node:assert/strict");
const { nodeDiff, inspection, safeText } = require("../gui/source-inspector");
const { generatedBanner } = require("../utils/fs");
const key = "src/modules/entry/_generated/schema.js";
const rootLine = (on) => "  rating: { type: Number" + (on ? ", index: true" : "") + " },";
const source = (on, { array = true, suffix = "", open = false, duplicate = false, extra = "" } = {}) => {
  const row = [
    generatedBanner("js", "entry.spec.js"),
    "  /* ---------- domain fields ---------- */",
    rootLine(on),
    "  items: { type: " + (array ? "[" : "") + "new Schema({",
    "  nested: { type: new Schema({",
    "  rating: { type: String, required: true },",
    '}, { _id: false, strict: "throw" }) },',
    open ? "" : '}, { _id: false, strict: "throw" })' + (array ? "], default: []" : "") + " },",
    duplicate ? rootLine(false) : "",
    extra,
    "};",
    suffix,
  ];
  return { data: Buffer.from(row.filter(Boolean).join("\n")) };
};
const view = (old, next) => {
  const m = { name: "entry", fields: [{ name: "rating", type: "integer" }] };
  const state = (file) => ({
    sources: new Map([["entry", { spec: {}, mod: m }]]),
    files: new Map([[key, file]]),
  });
  return inspection({
    inspect: { module: "entry", field: "rating" },
    go: false,
    design: { modules: [m] },
    before: state(old),
    after: state(next),
    files: [],
  }).generated;
};

for (const array of [true, false])
  test(
    "inspect only the root field when a nested " + (array ? "array" : "object") + " reuses its name",
    () => {
      const before = source(false, { array }),
        after = source(true, { array });
      const shown = view(before, after);
      assert.equal(shown.saved, rootLine(false));
      assert.equal(shown.proposed, rootLine(true));
      assert.equal(nodeDiff(before, after), "- " + rootLine(false) + "\n+ " + rootLine(true));
      if (array) assert.equal(safeText(after), undefined, "Full file access stays restricted");
    },
  );

test("implicit empty array handling never enables a private default or ambiguous file", () => {
  for (const changes of [
    { open: true },
    { duplicate: true },
    { suffix: "// default: [] }," },
    { extra: '  notes: { type: String, default: "fixture-value" },' },
    { extra: '  choices: { type: [String], default: ["fixture-value"] },' },
    { extra: "  privateKey: { type: String }," },
    { suffix: "// readPermission: withheld" },
  ]) {
    const file = source(true, changes);
    assert.equal(view(file, file).proposed, undefined);
    assert.equal(nodeDiff(source(false), file), undefined);
  }
});
