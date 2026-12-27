const test = require("node:test");
const assert = require("node:assert/strict");
test("guided fields preserve valid values, bind revisions and require an audit", async () => {
  const { review } = require("../commands/migrateFields");
  const records = [
    { key: "a", row: { itemId: "a", version: 1, sku: "old" } },
    { key: "b", row: { itemId: "b", version: 3, sku: "other", active: true } },
  ];
  const spec = {
    naming: { idField: "itemId" },
    fields: [
      { name: "sku", type: "string", minLength: 5, unique: true },
      { name: "active", type: "boolean", default: false },
      { name: "private", type: "string", internal: true, default: "hidden" },
    ],
  };
  const writes = [],
    audits = [];
  const store = {
    records: async () => records,
    save: async (key, row, set) => writes.push(set),
    audit: async (event) => audits.push(event),
  };
  const preview = (values, token) =>
    review(
      store,
      { spec, identity: ["test"], target: "item", driver: "sqlite", database: "test" },
      token,
      "operator",
      values,
    );
  const fix = { id: "a", field: "sku", value: "fixed" };
  for (const values of [
    [],
    [fix, fix],
    [{ ...fix, id: "b" }],
    [{ ...fix, value: "other" }],
    [{ ...fix, value: "x" }],
    [fix, { ...fix, field: "private" }],
  ]) {
    const plan = await preview(values);
    assert.ok(plan.issues.length);
    assert.equal(plan.approval, "");
  }
  const plan = await preview([fix]);
  assert.equal(plan.changes, 1);
  assert.equal(plan.skipped, 1);
  assert.equal(writes.length, 0);
  records[1].row.version++;
  await assert.rejects(preview([fix], plan.approval), /changed/);
  const fresh = await preview([fix]);
  assert.equal((await preview([fix], fresh.approval)).applied, 1);
  assert.equal(writes[0].active, false);
  assert.equal(writes[0].private, undefined);
  assert.equal(writes[0].version, 2);
  assert.equal(audits.length, 1);
});
test("bulk copies and constants only fill absent fields, keep sources private and never copy a protected field", async () => {
  const { review } = require("../commands/migrateFields");
  const records = [
    { key: "a", row: { itemId: "a", version: 1, original: "private text" } },
    { key: "b", row: { itemId: "b", version: 1, original: "abc", copy: "keep", active: true } },
  ];
  const writes = [];
  const store = {
    records: async () => records,
    save: async (key, row, set) => writes.push(set),
    audit: async () => {},
  };
  const context = {
    target: "item",
    identity: ["app"],
    spec: {
      naming: { idField: "itemId" },
      fields: [
        { name: "original", type: "string" },
        { name: "copy", type: "string" },
        { name: "active", type: "boolean" },
        { name: "internal", type: "string", internal: true },
      ],
    },
  };
  const values = [
    { field: "copy", from: "original" },
    { field: "active", value: false },
  ];
  const plan = await review(store, context, null, "", values);
  assert.equal(plan.changes, 1);
  assert.equal(plan.skipped, 1);
  assert.ok(plan.approval);
  assert.doesNotMatch(JSON.stringify(plan), /private text/);
  await assert.rejects(review(store, context, null, "", [{ field: "copy", from: "internal" }]));
  await review(store, context, plan.approval, "operator", values);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].copy, "private text");
  assert.equal(writes[0].active, false);
});

test("IAM collections and blank correction IDs never receive a bulk approval", async () => {
  const { review } = require("../commands/migrateFields");
  const spec = { naming: { idField: "userId" }, fields: [{ name: "active", type: "boolean" }] };
  const store = { records: async () => [{ row: { userId: "one", version: 1 } }] };
  for (const target of ["users", "roles", "sessions", "auth", "custom"]) {
    await assert.rejects(
      review(
        store,
        { spec: { ...spec, ...(target === "custom" ? { domain: "iam" } : {}) }, target },
        null,
        null,
        [{ field: "active", value: true }],
      ),
      /protected/,
    );
  }
  await assert.rejects(
    review(store, { spec, target: "order" }, null, null, [{ field: "active", value: true, id: "" }]),
  );
});

test("compound uniqueness binds corrections and approval to public index definitions", async () => {
  const { review } = require("../commands/migrateFields");
  const spec = {
    naming: { idField: "itemId" },
    fields: [
      { name: "region", type: "string" },
      { name: "count", type: "integer", default: 0 },
      { name: "secret", type: "string", readPermission: "private" },
    ],
    extraIndexes: [{ fields: { region: 1, count: -1 }, options: { unique: true } }],
  };
  const rows = [
    { itemId: "one", region: "a", count: 0, version: 1 },
    { itemId: "two", region: "a", version: 1 },
  ];
  const store = { records: async () => rows.map((row) => ({ key: row.itemId, row })) };
  const preview = (token) =>
    review(store, { spec, target: "item", identity: ["app"] }, token, "operator", []);
  const blocked = await preview();
  assert.equal(blocked.approval, "");
  assert.deepEqual(blocked.issues, ["two · duplicate combination region, count"]);
  rows[1].region = "b";
  const valid = await preview();
  assert.ok(valid.approval);
  spec.extraIndexes[0].fields.region = -1;
  await assert.rejects(preview(valid.approval), /changed/);
  spec.extraIndexes[0].options.sparse = true;
  await assert.rejects(preview(), /custom migration/);
  delete spec.extraIndexes[0].options.sparse;
  spec.extraIndexes[0].fields.secret = 1;
  await assert.rejects(preview(), /custom migration/);
});

test("replacements and trimming touch only matching public, mutable records and cannot be replayed", async () => {
  const { review } = require("../commands/migrateFields");
  const input = {
    target: "item",
    identity: ["app"],
    spec: {
      naming: { idField: "itemId" },
      fields: [
        { name: "region", type: "string", unique: true },
        { name: "enabled", type: "boolean" },
        { name: "count", type: "integer", min: 0 },
        { name: "old", type: "string", updatable: false },
        { name: "hidden", type: "text", internal: true },
      ],
    },
  };
  const rows = [
    { itemId: "a", version: 1, region: " local ", enabled: false, count: 0 },
    { itemId: "b", version: 2, region: "remote", enabled: true, count: 5 },
    { itemId: "c", version: 1 },
  ];
  const audits = [];
  const store = {
    records: async () => rows.map((row) => ({ row, key: row.itemId })),
    save: async (k, r, p) => Object.assign(r, p),
    audit: async (e) => audits.push(e),
  };
  const run = (values, token) => review(store, input, token, "fixture", values);
  const rules = [
    { field: "region", transform: "trim" },
    { field: "enabled", match: false, value: true },
    { field: "count", match: 0, value: 1 },
  ];
  for (const bad of [
    { field: "count", transform: "trim" },
    { field: "region", transform: "script" },
    { field: "old", match: "x", value: "y" },
    { field: "hidden", transform: "trim" },
    { field: "enabled", match: "false", value: true },
    { field: "count", match: 0, value: -1 },
    { field: "region", match: null, value: "all" },
    { field: "region", transform: "trim", from: "x" },
  ])
    await assert.rejects(run([bad]));
  const collision = await run([{ field: "region", match: " local ", value: "remote" }]);
  assert.ok(!collision.approval && collision.issues.length);
  rows[0].isArchived = true;
  assert.equal((await run(rules)).approval, "");
  delete rows[0].isArchived;
  const plan = await run(rules);
  assert.deepEqual([plan.changes, plan.skipped, plan.rows.length], [1, 2, 3]);
  assert.ok(!JSON.stringify(plan).includes("local"));
  assert.ok(plan.approval);
  await assert.rejects(run(rules.slice(1), plan.approval));
  assert.equal((await run(rules, plan.approval)).applied, 1);
  assert.deepEqual(rows[0].region, "local");
  assert.equal(rows[0].enabled, true);
  assert.equal(rows[0].count, 1);
  assert.equal(rows[2].count, undefined);
  assert.equal(audits.length, 1);
  await assert.rejects(run(rules, plan.approval));
});
