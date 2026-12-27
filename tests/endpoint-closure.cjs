const test = require("node:test");
const assert = require("node:assert/strict");
const { describeBehavior, patchBehavior } = require("../gui/domain-project");
const { publicBehavior } = require("../gui/workspace-architecture");
async function design(runtime = "go") {
  const { starter, plan, readDesign, commands } = await import("../gui/web/design.mjs");
  const d = starter();
  d.runtime = runtime;
  d.nodeDatabase = d.database = "sqlite";
  const m = d.modules[0];
  m.lockedViews = ["endpoints"];
  return { d, m, plan, readDesign, commands };
}
for (const runtime of ["go", "node"]) {
  test(
    runtime + " legacy endpoint locks stay closed through design import, GUI generation and CLI preview",
    async () => {
      const { d, m, plan, readDesign, commands } = await design(runtime);
      const original = structuredClone(d);
      const declaration = plan(d);
      assert.deepEqual(declaration.modules[0].behavior, { actions: [], bulk: false });
      assert.deepEqual(d, original);
      const restored = readDesign(JSON.stringify(d));
      assert.deepEqual(restored.modules[0].lockedViews, ["endpoints"]);
      assert.deepEqual(restored.modules[0].behavior, { actions: [], bulk: false });
      assert.deepEqual(plan(restored), declaration);
      const preview = commands(declaration)[1];
      assert.deepEqual(JSON.parse(preview[preview.indexOf("--module-options") + 1]), {
        actions: [],
        bulk: false,
      });
      assert.equal(declaration.modules[1].behavior, undefined);
      assert.equal(m.behavior, undefined);
    },
  );
  test(
    runtime + " new endpoint choices distinguish an explicit opt-out, ordinary operations and invalid input",
    async () => {
      const { d, m, plan } = await design(runtime);
      delete m.lockedViews;
      for (const behavior of [
        { actions: ["find"], bulk: false },
        { actions: [], bulk: false },
        { bulk: false },
      ]) {
        m.behavior = behavior;
        assert.deepEqual(plan(d).modules[0].behavior, behavior);
      }
      for (const behavior of [
        { actions: [] },
        { actions: null },
        { actions: [], bulk: true },
        { actions: ["bad"], bulk: false },
        { bulk: "false" },
        { bulk: null },
      ]) {
        m.behavior = behavior;
        assert.throws(() => plan(d));
      }
    },
  );
}
test("saved source retains disabled actions and bulk policy on projection, field edits and subsequent review", async () => {
  const { d, m, readDesign } = await design();
  delete m.lockedViews;
  const spec = { name: m.name, fields: {}, statuses: m.statuses, actions: [], bulk: false };
  describeBehavior(spec, m, d);
  assert.deepEqual(m.behavior, { actions: [], bulk: false });
  assert.deepEqual(publicBehavior(m.behavior), { behavior: { actions: [], bulk: false } });
  const edited = readDesign(JSON.stringify(d)).modules[0];
  assert.equal(patchBehavior({ mod: m, spec }, edited, {}), false);
  edited.behavior.actions = ["find"];
  assert.throws(() => patchBehavior({ mod: m, spec }, edited, {}));
  assert.deepEqual(spec.actions, []);
  assert.equal(spec.bulk, false);
});
test("a legacy lock is never silently replaced with a default crud grant when serializing", async () => {
  const { d, m, plan } = await design();
  m.behavior = { transitions: Object.fromEntries(m.statuses.map((s) => [s, []])) };
  const own = plan(d).modules[0];
  assert.deepEqual(own.behavior, { transitions: m.behavior.transitions, actions: [], bulk: false });
  assert.equal(m.behavior.actions, undefined);
});
