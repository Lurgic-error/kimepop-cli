const { test } = require("node:test");
const assert = require("node:assert/strict");
const { review } = require("../commands/migrateFields");
const bridge = require("../gui/migrations");

test("CSV rejects IAM and protected fields and binds corrections to a single tenant and version", async (t) => {
  const fields = [
    { name: "label", type: "string" },
    ...Object.entries({
      secretCode: {},
      amount: { inList: false },
      private: { internal: true },
      frozen: { updatable: false },
      restricted: { writePermission: "item:approve" },
    }).map(([name, extra]) => ({ name, type: "string", ...extra })),
  ];
  const row = { itemId: "T01", version: 1 };
  const ctx = {
    target: "item",
    driver: "sqlite",
    database: "test",
    identity: ["one"],
    spec: { fields, naming: { idField: "itemId" } },
  };
  const store = { records: async () => [{ key: "T01", row }] };
  const preview = (batch) => review(store, ctx, null, "", [], batch);
  const { template, cells } = await preview({ template: true });
  assert.equal(cells, 1);
  assert.match(template, /,label,string,/);
  const text = template.trimEnd() + "fixed\r\n";
  ctx.identity = ["other"];
  await assert.rejects(preview({ text }), /stale/);
  ctx.identity = ["one"];
  row.version = "1";
  await assert.rejects(preview({ text }), /versions/);
  row.version = 1;
  row.label = "valid";
  await assert.rejects(preview({ text }), /stale/);
  ctx.spec.domain = "IAM";
  await assert.rejects(preview({ template: true }), /protected/);
});
test("GUI refuses ambiguous CSV, unsupported mode and oversized input before CLI execution", async () => {
  const service = bridge("unused", [], () => ({ revision: "v", design: { modules: [{ name: "item" }] } }));
  for (const invalid of [
    { csv: "template" },
    { format: "csv", csv: "value", values: [] },
    { format: "csv-template", csv: "" },
    { format: "csv", csv: "" },
    { format: "csv", csv: "x".repeat(262145) },
    { format: "sql" },
    { values: { format: "csv" } },
  ]) {
    await assert.rejects(
      service.preview({ target: "item", revision: "v", ...invalid }),
      /Invalid corrections/,
    );
  }
});
