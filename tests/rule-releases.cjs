const assert = require("node:assert/strict");
const test = require("node:test");
const {
  availableReleases,
  adoptRelease,
  publishRule,
  pinStatus,
  detachRule,
} = require("../gui/web/rule-library.mjs");
const { validateBehavior } = require("../gui/web/domain.mjs");
const { normalizeSpec, specFileBody } = require("../utils/spec");
const { describeBehavior, patchBehavior } = require("../gui/domain-project");
const { design, pinned, series, publication } = require("./fixtures/rule-releases.cjs");

function editAndPublish(d) {
  const [src] = d.modules;
  src.behavior.workflowPolicy.rules[0].condition.value = "5";
  src.behavior.workflowPolicy.version++;
  src.behavior.ruleLibrary = publishRule(d, src, "minimum");
}
test("Explicit publication and mapped adoption preserve the existing local rule until review", async () => {
  const { plan, readDesign } = await import("../gui/web/design.mjs");
  for (const runtime of ["go", "node"]) {
    const d = await design(runtime),
      [src, dst] = d.modules;
    assert.deepEqual(availableReleases(d, dst), []);
    src.behavior.ruleLibrary = publishRule(d, src, "minimum", series);
    assert.deepEqual(src.behavior.ruleLibrary, { releases: [publication(1)] });
    assert.throws(() => publishRule(d, src, "minimum"), /already|unchanged/i);
    const [v1] = availableReleases(d, dst);
    assert.deepEqual(v1.inputs[0].choices, ["quantity"]);
    assert.throws(
      () => adoptRelease(d, dst, v1, { id: "minimumClaim", mapping: { units: "comment" } }),
      /field|compatible/i,
    );
    const imported = adoptRelease(d, dst, v1, { id: "minimumClaim", mapping: { units: "quantity" } });
    assert.deepEqual(imported.rule, {
      id: "minimumClaim",
      condition: { field: "quantity", op: "gte", value: "2" },
    });
    assert.deepEqual(imported.library, {
      pins: [{ id: "minimumClaim", series, version: 1, fields: ["quantity"] }],
    });
    dst.statuses = ["draft", "active"];
    dst.behavior = {
      workflowPolicy: {
        version: 3,
        rules: [{ ...imported.rule, onWrite: true }],
        guards: [
          { from: "draft", to: "active", rule: "minimumClaim", permission: "claim:activate", independent: true },
        ],
      },
      scenarios: [
        {
          id: "small",
          rule: "minimumClaim",
          expected: "allow",
          at: "2026-12-01T00:00:00Z",
          facts: { quantity: 3 },
        },
      ],
      ruleLibrary: imported.library,
    };
    assert.equal(pinStatus(d, dst, "minimumClaim").state, "current");
    const before = structuredClone(dst);
    editAndPublish(d);
    assert.deepEqual(dst, before);
    const [newest, previous] = availableReleases(d, dst);
    assert.equal(newest.version, 2);
    assert.equal(previous.version, 1);
    assert.equal(pinStatus(d, dst, "minimumClaim").state, "available");
    const next = adoptRelease(d, dst, newest, {
      id: "minimumClaim",
      mapping: { units: "quantity" },
      update: true,
    });
    assert.equal(next.rule.onWrite, true);
    assert.equal(next.rule.condition.value, "5");
    assert.equal(next.library.pins[0].version, 2);
    assert.deepEqual(dst, before);
    dst.behavior.workflowPolicy.rules[0] = next.rule;
    dst.behavior.workflowPolicy.version++;
    dst.behavior.ruleLibrary = next.library;
    assert.equal(pinStatus(d, dst, "minimumClaim").state, "current");
    assert.deepEqual(dst.behavior.scenarios, before.behavior.scenarios);
    assert.deepEqual(dst.behavior.workflowPolicy.guards, before.behavior.workflowPolicy.guards);
    const roundtrip = readDesign(JSON.stringify(d));
    assert.deepEqual(roundtrip.modules[1].behavior.ruleLibrary, dst.behavior.ruleLibrary);
    const planned = plan(roundtrip);
    assert.deepEqual(planned.modules[0].behavior.ruleLibrary, src.behavior.ruleLibrary);
    assert.equal(planned.modules[1].behavior.ruleLibrary.pins[0].version, 2);
  }
});
test("Archived, protected, unavailable, ambiguous or other-service publishers cannot change a pinned rule", async () => {
  for (const alter of [
    (d) => (d.modules[0].lockedViews = ["workflow"]),
    (d) => (d.modules[0].lockedIndexes = ["units"]),
    (d) => (d.modules[0].fields[0].options = { classification: "restricted" }),
    (d) => (d.modules[0].domain = "iam"),
    (d) => (d.modules[0].service = "other"),
    (d) => d.modules.push({ ...structuredClone(d.modules[0]), name: "alias" }),
    (d) => d.modules.push(structuredClone(d.modules[0])),
    (d) => (d.architecture = { resources: [{ service: d.name, name: "threshold", archived: true }] }),
    (d) => (d.architecture = { services: [{ name: d.name, archived: true }] }),
    (d) => d.modules.shift(),
  ]) {
    const d = await pinned(),
      dst = d.modules[1];
    editAndPublish(d);
    const newest = availableReleases(d, dst)[0];
    const saved = structuredClone(dst);
    alter(d);
    assert.equal(pinStatus(d, dst, "minimumClaim").state, "unavailable");
    assert.throws(
      () => adoptRelease(d, dst, newest, { id: "minimumClaim", mapping: { units: "quantity" }, update: true }),
      /changed|unavailable|again/i,
    );
    validateBehavior(dst, "go:sqlite");
    validateBehavior(dst, "node:sqlite");
    assert.equal(detachRule(dst, "minimumClaim"), undefined);
    assert.deepEqual(dst, saved);
  }
});
test("A release cannot overwrite local edits or take control of another rule", async () => {
  const d = await pinned(),
    [src, dst] = d.modules;
  editAndPublish(d);
  const latest = availableReleases(d, dst)[0];
  assert.throws(
    () => adoptRelease(d, dst, latest, { id: "minimumClaim", mapping: { units: "quantity" } }),
    /unique|existing|different/i,
  );
  assert.throws(
    () => adoptRelease(d, dst, latest, { id: "other", mapping: { units: "quantity" }, update: true }),
    /pin|unavailable/i,
  );
  dst.behavior.workflowPolicy.rules[0].condition.value = "15";
  assert.equal(pinStatus(d, dst, "minimumClaim").state, "edited");
  assert.throws(
    () => adoptRelease(d, dst, latest, { id: "minimumClaim", mapping: { units: "quantity" }, update: true }),
    /local|edited|changed/i,
  );
  assert.throws(() => publishRule(d, dst, "minimumClaim"), /detach|pin/i);
  assert.throws(() => publishRule(d, src, "missing"), /rule/i);
});
test("Compiled drafts reject private data, forged releases, extension keys and excessive publication histories", async () => {
  for (const modify of [
    (r) => (r.rule.onWrite = true),
    (r) => (r.rule.condition.field = "@actor.userId"),
    (r) => (r.rule.condition.value = "invalid"),
    (r) => (r.inputs[0].type = "number"),
    (r) => (r.inputs[0].name = "unavailable"),
    (r) => (r.series = "foreign/url"),
    (r) => (r.version = 2),
    (r) => (r.actor = "administrator"),
    (r) => (r.scenarios = []),
    (r, lib) => lib.releases.push({ ...r, version: 1 }),
    (r, lib) => (lib.releases = Array.from({ length: 33 }, (_, i) => ({ ...r, version: i + 1 }))),
    (r, lib, m) => (m.fields[0].options = { readPermission: "claim:inspect", classification: "restricted" }),
  ]) {
    const d = await pinned(),
      m = d.modules[0],
      lib = m.behavior.ruleLibrary;
    modify(lib.releases[0], lib, m);
    for (const driver of ["go:sqlite", "node:sqlite"])
      assert.throws(
        () => validateBehavior(m, driver),
        /library|public|rule|publication|release|field|comparison|literal/i,
      );
  }
  for (const modify of [
    (p) => (p.version = 0),
    (p) => (p.id = "other"),
    (p) => (p.fields = ["invalid"]),
    (p) => (p.fields = ["quantity", "quantity"]),
    (p) => (p.url = "external"),
  ]) {
    const m = (await pinned()).modules[1];
    modify(m.behavior.ruleLibrary.pins[0]);
    assert.throws(() => validateBehavior(m, "node:sqlite"), /library|public|rule|pin|field/i);
  }
});
test("Node source retains versions and hidden extensions, rejects a rewrite of existing publications", async () => {
  const src = (await pinned()).modules[0];
  const raw = {
    name: src.name,
    fields: { units: { type: "integer", required: true } },
    ...structuredClone(src.behavior),
  };
  const normalized = normalizeSpec(raw);
  assert.deepEqual(specFileBody(normalized).ruleLibrary, raw.ruleLibrary);
  const mod = { name: src.name, fields: src.fields, statuses: src.statuses };
  describeBehavior(raw, mod);
  assert.deepEqual(mod.behavior.ruleLibrary, src.behavior.ruleLibrary);
  const tampered = structuredClone(mod);
  tampered.behavior.ruleLibrary.releases[0].rule.condition.value = "20";
  assert.throws(() => patchBehavior({ spec: raw, mod }, tampered, raw.fields), /immutable|retain|keep|history/i);
  const extension = structuredClone(raw);
  extension.ruleLibrary.releases[0].unrecognized = "hidden-author-extension";
  assert.throws(() => normalizeSpec(extension), /library|publication|published rule|release/i);
  const locked = { name: src.name, fields: src.fields, statuses: src.statuses };
  describeBehavior(extension, locked);
  assert.ok(locked.lockedViews.includes("workflow"));
  assert.equal(JSON.stringify(locked).includes("hidden-author-extension"), false);
  const updated = structuredClone(locked);
  (updated.behavior ??= {}).basePath = "price-rules";
  patchBehavior({ spec: extension, mod: locked }, updated, extension.fields);
  assert.equal(extension.ruleLibrary.releases[0].unrecognized, "hidden-author-extension");
});
test("Raw review and inspector omit protected library extensions from both source formats", async () => {
  const { publicDefinition } = require("../gui/source-inspector");
  const module = (await pinned()).modules[0];
  const raw = { name: module.name, fields: { units: { type: "integer", required: true } }, ...module.behavior };
  const visible = () => [
    publicDefinition("threshold.spec.js", "module.exports = " + JSON.stringify(raw) + ";"),
    publicDefinition("threshold.spec.json", JSON.stringify(raw)),
  ];
  assert.deepEqual(visible(), [true, true]);
  raw.ruleLibrary.releases[0].unrecognized = "hidden-author-extension";
  assert.deepEqual(visible(), [false, false]);
});

const { project } = require("./fixtures/rule-releases.cjs");
const fs = require("node:fs"),
  path = require("node:path");
async function typedRelease(runtime) {
  const { field } = await import("../gui/web/design.mjs");
  const d = await pinned(runtime),
    [src, dst] = d.modules;
  const details = (tier, cost, days) => [
    { ...field(tier, "enum"), arg: "Basic,Gold" },
    { ...field(cost, "decimal"), arg: "12,2" },
    { ...field(days, "integer"), array: true },
  ];
  src.fields.push(...details("tier", "cost", "days"));
  dst.fields.push(
    ...details("level", "amount", "counts"),
    { ...field("otherLevel", "enum"), arg: "Basic,Silver" },
    { ...field("otherAmount", "decimal"), arg: "12,3" },
  );
  src.behavior.workflowPolicy.rules.push(
    {
      id: "total",
      start: "2026-01-01",
      condition: {
        all: [
          { field: "cost", op: "gte", value: "0.50" },
          { field: "days", calc: "sum", op: "gt", value: "4" },
        ],
      },
    },
    {
      id: "access",
      match: "unique",
      condition: { any: ["Basic", "Gold"].map((value) => ({ all: [{ field: "tier", op: "eq", value }] })) },
      outcomes: ["deny", "allow"],
    },
  );
  for (const [id, mapping, key] of [
    ["total", { cost: "amount", days: "counts" }, "2"],
    ["access", { tier: "level" }, "3"],
  ]) {
    src.behavior.ruleLibrary = publishRule(d, src, id, key.repeat(32));
    const item = availableReleases(d, dst).find((r) => r.rule.id === id);
    assert.deepEqual(
      item.inputs.map((f) => f.choices),
      Object.values(mapping).map((v) => [v]),
    );
    const adopted = adoptRelease(d, dst, item, { id: id + "Check", mapping });
    dst.behavior.workflowPolicy.rules.push(adopted.rule);
    dst.behavior.ruleLibrary = adopted.library;
  }
  return d;
}
test("Public versions retain exact decimals, dates, list operators and explicit denial rows", async () => {
  const { scenarioResult } = require("../gui/web/rule-library.mjs");
  for (const runtime of ["node", "go"]) {
    const d = await typedRelease(runtime);
    for (const m of d.modules) validateBehavior(m, runtime + ":sqlite");
    for (const [rule, facts, expected, expectedPath] of [
      ["accessCheck", { level: "Basic" }, "deny", "case:1"],
      ["accessCheck", { level: "Gold" }, "allow", "case:2"],
      ["totalCheck", { amount: "0.50", counts: [4, 1] }, "allow", "condition:true"],
      ["totalCheck", { amount: "0.49", counts: [4, 1] }, "deny", "condition:false"],
    ]) {
      assert.equal(
        scenarioResult(d.modules[1], {
          id: "test",
          rule,
          at: "2026-01-02T00:00:00Z",
          facts,
          expected,
          expectedPath,
        }).matches,
        true,
      );
    }
  }
});
for (const runtime of ["go", "node"]) {
  const go = runtime === "go",
    skip = process.env.KP_OPERATIONS_LIVE !== "1" || (go && !process.env.KIMEPOP_GUI_TEST_GO);
  test(
    runtime + " CLI saves rule releases and pins without embedding them or changing unrelated code",
    { skip, timeout: 260000 },
    async (t) => {
      const d = await typedRelease(runtime);
      const { modules, folder, raw, run } = await project(t, d);
      const [publisher, consumer] = modules;
      for (const alter of [
        (r) => (r.rule.onWrite = true),
        (r) => (r.inputs[0].name = "foreign"),
        (r) => (r.inputs[0].type = "dateOnly"),
        (r) => (r.version = 2),
        (r) => (r.user = "caller"),
        (r) => (r.rule.condition.field = "@actor.userId"),
      ]) {
        const invalid = [...publisher];
        const index = invalid.indexOf("--module-options") + 1;
        const settings = JSON.parse(invalid[index]);
        alter(settings.ruleLibrary.releases[0]);
        invalid[index] = JSON.stringify(settings);
        assert.throws(() => run(...invalid));
        assert.ok(!fs.existsSync(folder("threshold")));
      }
      run(...publisher);
      run(...consumer);
      const hook = path.join(folder("claim"), go ? "hooks.go" : "policies/claim.policy.js");
      fs.appendFileSync(hook, "\n// Authored fixture.\n");
      const preserved = fs.readFileSync(hook);
      run("generate");
      assert.ok(fs.readFileSync(hook).equals(preserved));
      for (const module of d.modules) {
        const generated = path.join(folder(module.name), go ? "module_gen.go" : "_generated/schema.js");
        assert.deepEqual(raw(module.name).ruleLibrary, module.behavior.ruleLibrary);
        const text = fs.readFileSync(generated, "utf8");
        assert.ok(!text.includes(series));
        assert.ok(!text.includes("ruleLibrary"));
      }
    },
  );
}
for (const runtime of ["node", "go"]) {
  const go = runtime === "go",
    skip = process.env.KP_OPERATIONS_LIVE !== "1" || (go && !process.env.KIMEPOP_GUI_TEST_GO);
  test(
    runtime + " reviewed releases preserve independent consumers, version guards and authored hooks",
    { skip, timeout: 300000 },
    async (t) => {
      const d = await pinned(runtime);
      const { root, cli, modules, folder, raw, run } = await project(t, d);
      for (const args of modules) run(...args);
      const hook = path.join(folder("claim"), go ? "hooks.go" : "policies/claim.policy.js");
      fs.appendFileSync(hook, "\n// Local fixture stays here.\n");
      const authored = fs.readFileSync(hook);
      const workspace = require("../gui/project")(root, cli);
      t.after(() => workspace.console.close());
      const existing = workspace.read();
      const lookup = (state, name) => state.design.modules.find((m) => m.name === name);
      const source = lookup(existing, "threshold");
      assert.deepEqual(source.behavior.ruleLibrary, d.modules[0].behavior.ruleLibrary);
      const history = source.behavior.ruleLibrary.releases;
      history[0].rule.condition.value = "3";
      await assert.rejects(
        workspace.review(existing.revision, existing.design),
        /immutable|retain|keep|history/i,
      );
      history[0].rule.condition.value = "2";
      source.behavior.workflowPolicy.rules[0].condition.value = "5";
      source.behavior.workflowPolicy.version++;
      source.behavior.ruleLibrary = publishRule(existing.design, source, "minimum");
      const publish = await workspace.review(existing.revision, existing.design);
      assert.deepEqual(raw("threshold").ruleLibrary, { releases: [publication(1)] });
      workspace.apply(publish.id);
      const updated = workspace.read();
      const independent = lookup(updated, "claim");
      assert.deepEqual(lookup(updated, "threshold").behavior.ruleLibrary, {
        releases: [publication(1), publication(2)],
      });
      assert.deepEqual(independent.behavior.ruleLibrary, d.modules[1].behavior.ruleLibrary);
      const candidate = pinStatus(updated.design, independent, "minimumClaim");
      assert.equal(candidate.state, "available");
      const next = adoptRelease(updated.design, independent, candidate.latest, {
        id: "minimumClaim",
        mapping: candidate.previous,
        update: true,
      });
      independent.behavior.ruleLibrary = next.library;
      const policy = independent.behavior.workflowPolicy;
      policy.rules[0] = next.rule;
      await assert.rejects(workspace.review(updated.revision, updated.design), /version/i);
      policy.version++;
      const migrate = await workspace.review(updated.revision, updated.design);
      assert.equal(raw("claim").ruleLibrary.pins[0].version, 1);
      workspace.apply(migrate.id);
      run("generate");
      const saved = workspace.read();
      const after = lookup(saved, "claim");
      assert.equal(pinStatus(saved.design, after, "minimumClaim").state, "current");
      assert.deepEqual(after.behavior.ruleLibrary, next.library);
      assert.deepEqual(after.behavior.workflowPolicy, policy);
      assert.ok(fs.readFileSync(hook).equals(authored));
    },
  );
  test(
    runtime + " generated SQLite writes use only the pinned local definition before and after review",
    { skip, timeout: 390000 },
    async (t) => {
      const design = await pinned(runtime),
        consumer = design.modules[1];
      editAndPublish(design);
      const candidate = pinStatus(design, consumer, "minimumClaim");
      const changed = adoptRelease(design, consumer, candidate.latest, {
        id: "minimumClaim",
        mapping: candidate.previous,
        update: true,
      });
      const { request, server, run, workspace } = await require("./fixtures/workflow-service.cjs").service(
        t,
        runtime,
        (m) => Object.assign(m, consumer),
      );
      t.after(() => workspace.console.close());
      const write = (quantity) => request("writer", "POST", "", { quantity });
      assert.equal((await write(1)).code, 422);
      const created = await write(3);
      assert.equal(created.code, 201);
      const id = "/" + created.data.claimId;
      await server.stop();
      const state = workspace.read();
      assert.equal(state.design.modules.length, 1);
      const [local] = state.design.modules;
      assert.equal(pinStatus(state.design, local, "minimumClaim").state, "unavailable");
      local.behavior.ruleLibrary = changed.library;
      local.behavior.workflowPolicy.version++;
      local.behavior.workflowPolicy.rules[0] = changed.rule;
      const proposal = await workspace.review(state.revision, state.design);
      workspace.apply(proposal.id);
      run("generate");
      await server.start(state.design, "second", new AbortController().signal, []);
      assert.equal((await write(3)).code, 422);
      assert.equal((await write(7)).code, 201);
      assert.equal((await request("writer", "PATCH", id, { quantity: 7 })).code, 409);
      assert.equal((await request("writer", "GET", id)).data.quantity, 3);
    },
  );
}
test("Only changed, original, public rules can be published and an unchanged edit wrapper keeps the pin", async () => {
  const { publicationCandidates } = require("../gui/web/rule-library.mjs");
  const d = await design(),
    [src, dst] = d.modules;
  assert.deepEqual(
    publicationCandidates(d, src).map((r) => r.id),
    ["minimum"],
  );
  src.behavior.ruleLibrary = publishRule(d, src, "minimum", series);
  assert.deepEqual(publicationCandidates(d, src), []);
  const local = src.behavior.workflowPolicy.rules[0];
  local.condition = { all: [local.condition] };
  assert.deepEqual(publicationCandidates(d, src), []);
  local.condition.all[0].value = "6";
  assert.deepEqual(
    publicationCandidates(d, src).map((r) => r.id),
    ["minimum"],
  );
  src.lockedIndexes = ["units"];
  assert.deepEqual(publicationCandidates(d, src), []);
  delete src.lockedIndexes;
  const release = availableReleases(d, dst)[0];
  const copy = adoptRelease(d, dst, release, { id: "check", mapping: { units: "quantity" } });
  dst.behavior = {
    workflowPolicy: {
      version: 1,
      rules: [{ ...copy.rule, condition: { all: [copy.rule.condition] }, onWrite: true }],
    },
    ruleLibrary: copy.library,
  };
  assert.deepEqual(publicationCandidates(d, dst), []);
  assert.equal(pinStatus(d, dst, "check").state, "current");
  src.behavior.workflowPolicy.rules.push({ id: "who", condition: { field: "@actor.userId", op: "present" } });
  assert.deepEqual(
    publicationCandidates(d, src).map((r) => r.id),
    ["minimum"],
  );
});
