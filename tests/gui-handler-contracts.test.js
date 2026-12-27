const { test } = require("node:test");
const assert = require("node:assert/strict");
const { describeBehavior, patchBehavior } = require("../gui/domain-project");
const { normalizeSpec, serializeSpec } = require("../utils/spec");
const summary = { target: "query", permission: "shop:summary", path: "summary", method: "GET" };
const output = { label: { type: "string", required: true }, count: { type: "integer" } };
const spec = { name: "shop", fields: { code: "string!" }, customActions: { summary } };
test("authored action output can be reviewed without editing the route, caller or implementation", () => {
  const source = structuredClone(spec),
    m = { name: source.name, statuses: [], fields: [{ name: "code", type: "string" }] };
  describeBehavior(source, m);
  assert.deepEqual(m.handlerResponses.summary, {
    path: "summary",
    method: "GET",
    permission: "shop:summary",
    output: {},
  });
  const draft = structuredClone(m);
  draft.handlerResponses.summary.output = output;
  for (const patch of [
    { permission: "new:grant" },
    { output: { token: { type: "string" } } },
    { output: { amount: { type: "integer", default: 5 } } },
    { path: "other" },
    { output: { name: { type: "secret" } } },
  ]) {
    const altered = structuredClone(draft);
    Object.assign(altered.handlerResponses.summary, patch);
    assert.throws(() => patchBehavior({ spec: structuredClone(source), mod: m }, altered, source.fields));
  }
  assert.ok(patchBehavior({ spec: source, mod: m }, draft, source.fields));
  assert.deepEqual(source.customActions.summary, { ...summary, output });
  const locked = { name: "user", statuses: [], fields: [] };
  describeBehavior({ ...source, domain: "iam" }, locked);
  assert.equal(locked.handlerResponses, undefined);
});
test("Node source response contracts round-trip and reject unsafe types, unknown options and record actions", () => {
  const normalize = (patch) =>
    normalizeSpec({ ...spec, customActions: { summary: { ...summary, ...patch } } });
  const m = normalize({ output });
  const text = serializeSpec(m);
  assert.match(text, /"output"/);
  const contract = require("../generators/swagger").generateSwagger(m);
  assert.match(contract, /count/);
  for (const patch of [
    { output: {} },
    { output: { token: "string" } },
    { output: { value: "secret" } },
    { output: { count: { type: "integer", default: 2 } } },
    { target: "record", method: "PATCH", event: "DONE", output },
    { builtin: "workflow", output },
  ])
    assert.throws(() => normalize(patch));
});
test("a manually authored query can coexist with designer actions without losing its handler or grants", () => {
  const source = structuredClone(spec);
  source.customActions.request = {
    builtin: "publish",
    target: "collection",
    method: "POST",
    path: "ask",
    permission: "shop:request",
    event: "SHOP_REQUEST",
  };
  const mod = { name: "shop", statuses: [], fields: [{ name: "code", type: "string" }] };
  describeBehavior(source, mod);
  assert.equal(mod.behavior.customActions.request.path, "ask");
  const next = structuredClone(mod);
  next.behavior.customActions.request.path = "ask-again";
  next.handlerResponses.summary.output = output;
  const forged = structuredClone(next);
  forged.behavior.customActions.summary = { ...next.behavior.customActions.request, path: "summary" };
  assert.throws(() => patchBehavior({ spec: structuredClone(source), mod }, forged, source.fields));
  assert.ok(patchBehavior({ spec: source, mod }, next, source.fields));
  assert.deepEqual(source.customActions.summary, { ...summary, output });
  assert.equal(source.customActions.request.path, "ask-again");
});
for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"])
  test(
    runtime + " requires old projects to install the validator before a handler contract can be applied",
    async (t) => {
      const fs = require("node:fs"),
        path = require("node:path");
      const go = runtime === "go";
      const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
      const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-handler-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const root = path.join(dir, "sales");
      const { commands, plan, blank, field, moduleSpec } = await import("../gui/web/design.mjs");
      const product = moduleSpec("shop");
      product.fields = [field("code", "string")];
      const d = {
        ...blank(),
        runtime,
        name: "sales",
        modules: [product],
        database: "sqlite",
        nodeDatabase: "sqlite",
      };
      const run = (args, cwd = root) =>
        require("node:child_process").execFileSync(cli[0], [...cli.slice(1), ...args], {
          cwd,
          stdio: "pipe",
        });
      for (const [i, args] of commands(plan(d)).entries()) run(args, i ? root : dir);
      const file = path.join(
        root,
        go ? "internal/modules/shop/shop.spec.json" : "src/modules/shop/shop.spec.js",
      );
      const raw = go ? JSON.parse(fs.readFileSync(file, "utf8")) : require(file);
      raw.customActions = { summary };
      fs.writeFileSync(
        file,
        (go ? "" : "module.exports = ") + JSON.stringify(raw, null, 2) + (go ? "\n" : ";\n"),
      );
      run(["generate"]);
      const workspace = require("../gui/project")(root, cli);
      const legacy = path.join(
        root,
        go ? "internal/application/actions.go" : "src/core/utils/fieldValues.js",
      );
      fs.unlinkSync(legacy);
      const before = workspace.read();
      before.design.modules[0].handlerResponses.summary.output = {
        servedAt: { type: "timestamp", required: true },
      };
      await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*response/i);
      const old = workspace.read();
      workspace.apply((await workspace.review(old.revision, old.design, "upgrade")).id);
      assert.ok(fs.existsSync(legacy));
      workspace.apply((await workspace.review(workspace.read().revision, before.design)).id);
      assert.deepEqual(
        workspace.read().design.modules[0].handlerResponses,
        before.design.modules[0].handlerResponses,
      );
    },
  );
test("the public response cannot declare a protected field from the module", () => {
  const source = { ...structuredClone(spec), fields: { code: { type: "string", internal: true } } };
  const mod = { name: "shop", statuses: [], fields: [{ name: "code", type: "string" }] };
  describeBehavior(source, mod);
  const next = structuredClone(mod);
  next.handlerResponses.summary.output = { code: { type: "string" } };
  assert.throws(() => patchBehavior({ spec: source, mod }, next, source.fields), /public/);
  assert.throws(
    () =>
      normalizeSpec({ ...source, customActions: { summary: { ...summary, output: { code: "string" } } } }),
    /public/,
  );
});
