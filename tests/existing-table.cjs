const test = require("node:test"),
  assert = require("node:assert/strict");
const { validateBehavior } = require("../gui/web/domain.mjs");
const mapping = {
  schema: "archive",
  table: "stores",
  id: "key",
  version: "revision",
  columns: { name: "caption" },
};
const mod = {
  name: "depot",
  statuses: [],
  fields: [{ name: "name", type: "string", required: true }],
  behavior: { existingTable: mapping, actions: ["list", "find"], bulk: false },
};
test("PostgreSQL mapping is opt-in, read only, closed and unambiguous", () => {
  validateBehavior(mod, "go:postgres");
  for (const engine of ["node:postgres", "go:sqlite", "go:mysql"])
    assert.throws(() => validateBehavior(mod, engine));
  for (const patch of [
    { table: "kp_records" },
    { schema: "pg_catalog" },
    { table: "items." },
    { columns: { name: "key" } },
    { columns: {} },
    { columns: { name: "caption", other: "b" } },
    { query: "anything" },
    { version: "" },
  ])
    assert.throws(() =>
      validateBehavior(
        { ...mod, behavior: { ...mod.behavior, existingTable: { ...mapping, ...patch } } },
        "go:postgres",
      ),
    );
  for (const patch of [
    { actions: ["list", "create"] },
    { bulk: true },
    { storage: "relational" },
    { customActions: {} },
  ])
    assert.throws(() => validateBehavior({ ...mod, behavior: { ...mod.behavior, ...patch } }, "go:postgres"));
  assert.throws(
    () =>
      require("../utils/spec").normalizeSpec({
        name: "depot",
        statuses: [],
        fields: { name: "string" },
        existingTable: mapping,
      }),
    /PostgreSQL/,
  );
});
