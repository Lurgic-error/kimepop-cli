const { test } = require("node:test");
const assert = require("node:assert/strict");

test("Go reserved module directories are rejected before generation, including nested modules", async () => {
  const { checkModule } = await import("../gui/web/design.mjs");
  const project = { runtime: "go", modules: [{ name: "catalog" }] };
  for (const name of ["vendor", "catalog/testdata", "testdata", "catalog/vendor"]) {
    assert.throws(() => checkModule(project, { name }), /reserved by Go/);
    assert.doesNotThrow(() => checkModule({ ...project, runtime: "node" }, { name }));
  }
  assert.doesNotThrow(() => checkModule(project, { name: "suppliers" }));
});
