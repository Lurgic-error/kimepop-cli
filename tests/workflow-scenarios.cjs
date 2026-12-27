const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { normalizeSpec, specFileBody } = require("../utils/spec");
const { describeBehavior, patchBehavior } = require("../gui/domain-project");
const { generated } = require("../gui/source-ownership");
const { validateBehavior } = require("../gui/web/domain.mjs");
let blank, moduleSpec, field, plan;
test.before(async () => {
  ({ blank, moduleSpec, field, plan } = await import("../gui/web/design.mjs"));
});

function sample(runtime = "node") {
  const claim = moduleSpec("claim");
  claim.fields = [
    field("quantity", "integer", true),
    field("verified", "boolean"),
    field("expires", "dateOnly"),
    field("label", "string"),
  ];
  claim.statuses = [];
  claim.behavior = {
    workflowPolicy: {
      version: 1,
      rules: [
        { id: "positive", condition: { field: "quantity", op: "gt", value: "0" } },
        {
          id: "check",
          condition: {
            all: [
              { field: "verified", op: "eq", value: "true" },
              { field: "expires", op: "afterNow" },
            ],
          },
        },
      ],
    },
    scenarios: [
      {
        id: "positiveCase",
        rule: "positive",
        at: "2026-12-24T00:00:00.000Z",
        facts: { quantity: 1, label: "fictionalCase" },
        expected: "allow",
      },
      { id: "missingCase", rule: "positive", at: "2026-12-24T00:00:00Z", facts: {}, expected: "deny" },
      {
        id: "expiredCase",
        rule: "check",
        at: "2026-12-24T00:00:00Z",
        facts: { verified: true, expires: "2026-12-23" },
        expected: "deny",
      },
    ],
  };
  return {
    ...blank(),
    name: "practice",
    runtime,
    database: "sqlite",
    nodeDatabase: "sqlite",
    modules: [claim],
  };
}
function specOf(m) {
  return {
    name: m.name,
    fields: Object.fromEntries(m.fields.map(({ name, type, array }) => [name, { type, array: !!array }])),
    ...structuredClone(m.behavior),
  };
}
function addAggregate(draft) {
  const m = draft.modules[0];
  m.fields.push({ ...field("items", "integer"), array: true });
  m.behavior.workflowPolicy.rules.push({
    id: "aggregate",
    condition: {
      all: [
        { field: "items", calc: "sum", op: "eq", value: "5" },
        { field: "items", calc: "count", op: "eq", value: "2" },
      ],
    },
  });
  m.behavior.scenarios.push({
    id: "aggregateCase",
    rule: "aggregate",
    at: "2026-12-24T00:00:00Z",
    facts: { items: [2, 3] },
    expected: "allow",
  });
}
function addPaths(draft) {
  const { workflowPolicy, scenarios } = draft.modules[0].behavior;
  workflowPolicy.rules.push({
    id: "bands",
    match: "unique",
    outcomes: ["deny", "allow", "deny"],
    start: "2026-01-01",
    end: "2026-12-31",
    condition: {
      any: ["1", "2", "3"].map((value) => ({ all: [{ field: "quantity", op: "eq", value }] })),
    },
  });
  scenarios[1].expectedPath = "unknown";
  scenarios[2].expectedPath = "condition:false";
  for (const [id, facts, expectedPath, at = "2026-12-24T00:00:00Z"] of [
    ["explicitDenial", { quantity: 1 }, "case:1"],
    ["explicitAllowance", { quantity: 2 }, "case:2"],
    ["unlisted", { quantity: 0 }, "unmatched"],
    ["incomplete", {}, "unknown"],
    ["inactive", { quantity: 1 }, "inactive", "2027-01-01T00:00:00Z"],
  ]) {
    scenarios.push({
      id, rule: "bands", at, facts,
      expected: id === "explicitAllowance" ? "allow" : "deny", expectedPath,
    });
  }
}
test("saved paths distinguish an explicit denial from the wrong row, missing data and effective dates", async () => {
  const { scenarioResult } = await import("../gui/web/rule-library.mjs");
  for (const runtime of ["node", "go"]) {
    const draft = sample(runtime);
    addPaths(draft);
    const m = draft.modules[0], { scenarios } = m.behavior;
    assert.doesNotThrow(() => plan(draft));
    assert.deepEqual(specFileBody(normalizeSpec(specOf(m))).scenarios, scenarios);
    for (const s of scenarios) {
      const observed = scenarioResult(m, s);
      assert.equal(observed.matches, true, s.id);
      assert.equal(observed.path, s.expectedPath ?? "condition:true", s.id);
      assert.equal(JSON.stringify(observed).includes("fictionalCase"), false);
    }
    const denied = scenarios.find((s) => s.id === "explicitDenial");
    for (const [facts, path] of [
      [{ quantity: 3 }, "case:3"], [{ quantity: 0 }, "unmatched"], [{}, "unknown"],
    ]) {
      const observed = scenarioResult(m, { ...denied, facts });
      assert.equal(observed.actual, "deny");
      assert.equal(observed.path, path);
      assert.equal(observed.matches, false, "A different reason cannot satisfy the same denial.");
      const unpinned = { ...denied, facts };
      delete unpinned.expectedPath;
      assert.equal(scenarioResult(m, unpinned).matches, true);
    }
    for (const path of ["", null, 1, true, "case:0", "case:01", "case:4", "condition:false", "unexpected"]) {
      const changed = structuredClone(m);
      changed.behavior.scenarios.find((s) => s.id === denied.id).expectedPath = path;
      assert.throws(() => validateBehavior(changed, runtime + ":sqlite"), /scenario/i);
      assert.throws(() => normalizeSpec(specOf(changed)), /scenario/i);
    }
    assert.throws(() => scenarioResult(m, { ...scenarios[1], expectedPath: "case:1" }), /scenario/i);
    assert.throws(() => scenarioResult(m, { ...scenarios[1], expectedPath: "unmatched" }), /scenario/i);
  }
});
test("saved array cases execute sum and count, rejecting oversized, nested or protected elements", async () => {
  const { scenarioResult } = await import("../gui/web/rule-library.mjs");
  for (const runtime of ["node", "go"]) {
    const draft = sample(runtime);
    addAggregate(draft);
    const m = draft.modules[0],
      s = m.behavior.scenarios.at(-1);
    assert.doesNotThrow(() => plan(draft));
    assert.equal(scenarioResult(m, s).matches, true);
    assert.equal(scenarioResult(m, { ...s, facts: { items: [5] } }).matches, false);
    assert.equal(scenarioResult(m, { ...s, facts: { items: Array(32).fill(1) } }).actual, "deny");
    for (const items of [[1, null], ["2", 3], [[]], [{}], Array(33).fill(1), {}, 5, [1.2]]) {
      const bad = structuredClone(m);
      bad.behavior.scenarios.at(-1).facts.items = items;
      assert.throws(() => validateBehavior(bad, runtime + ":sqlite"), /scenario/i);
      assert.throws(() => normalizeSpec(specOf(bad)), /scenario/i);
    }
    m.fields.at(-1).readPermission = "claims:private";
    assert.throws(() => scenarioResult(m, s), /public|protected/i);
  }
});
test("Node normalizes the same saved scenarios as Go and retains them in the declaration", () => {
  for (const runtime of ["go", "node"]) {
    const draft = sample(runtime);
    assert.doesNotThrow(() => plan(draft));
    const spec = specOf(draft.modules[0]);
    const normalized = normalizeSpec(spec);
    assert.deepEqual(normalized.scenarios, spec.scenarios);
    assert.deepEqual(specFileBody(normalized).scenarios, spec.scenarios);
  }
});
test("both draft validators and raw Node declarations reject malformed, stale and protected test facts", () => {
  for (const [kind, alter] of Object.entries({
    typed: (s) => (s.facts.quantity = "1"),
    integer: (s) => (s.facts.quantity = 3.5),
    timestamp: (s) => (s.at = "2026-02-31T00:00:00Z"),
    bool: (s) => (s.facts.verified = 1),
    date: (s) => (s.facts.expires = "2026-02-31"),
    injection: (s) => (s.run = "no"),
    hidden: (s) => (s.facts.privateKey = "synthetic"),
    unknown: (s) => (s.rule = "retired"),
    missing: (s) => delete s.facts,
    blank: (s) => (s.id = ""),
    duplicate: (s) => (s.id = "missingCase"),
    absentPolicy: (_s, b) => delete b.workflowPolicy,
    nested: (s) => (s.facts.label = {}),
    unsafeID: (s) => (s.id = "constructor"),
    operators: (s) => (s.expected = "keep"),
    oversized: (s) => (s.facts.label = "x".repeat(257)),
  })) {
    const mod = sample().modules[0];
    alter(mod.behavior.scenarios[0], mod.behavior);
    for (const driver of ["go:sqlite", "node:sqlite"])
      assert.throws(() => validateBehavior(mod, driver), /scenario|public field/i, kind + " in " + driver);
    assert.throws(() => normalizeSpec(specOf(mod)), /scenario|public field/i, kind + " in Node spec");
  }
});
test("existing source hides unsupported scenario facts and retains protected bytes on unrelated edits", () => {
  for (const kind of ["readPermission", "unknown", "locked", "withoutPolicy"]) {
    const mod = sample().modules[0],
      spec = specOf(mod);
    delete mod.behavior;
    if (kind === "readPermission") {
      spec.fields.label.readPermission = "claims:private";
    }
    if (kind === "unknown") {
      spec.scenarios[0].facts.gone = "fictionalCase";
    }
    if (kind === "locked") {
      spec.lockPublished = true;
    }
    if (kind === "withoutPolicy") {
      delete spec.workflowPolicy;
    }
    const unchanged = structuredClone(spec);
    describeBehavior(spec, mod);
    assert.equal(JSON.stringify(mod).includes("fictionalCase"), false, kind);
    assert.ok(mod.lockedViews.includes("workflow"));
    const next = structuredClone(mod);
    next.behavior ??= {};
    next.behavior.basePath = "claims-review";
    patchBehavior({ spec, mod }, next, spec.fields);
    assert.deepEqual(spec.scenarios, unchanged.scenarios);
    assert.deepEqual(spec.workflowPolicy, unchanged.workflowPolicy);
  }
});
test("scenario regeneration protects authored Go tests and only accepts the owned generated file", () => {
  const file = "internal/modules/claim/scenarios_gen_test.go";
  const owned = { data: Buffer.from("// Code generated by kimepop-go. DO NOT EDIT.\npackage claim\n") };
  assert.equal(generated(file, owned), true);
  assert.equal(generated(file, { data: Buffer.from("package claim\n") }), false);
  assert.equal(generated(file.replace("_gen", ""), owned), false);
});

for (const runtime of ["node", "go"])
  test(
    runtime +
      " generates executable scenario checks, preserves authored work and retires old fixtures after review",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
    },
    async (t) => {
      const { commands } = await import("../gui/web/design.mjs");
      const draft = sample(runtime),
        go = runtime === "go";
      addAggregate(draft);
      addPaths(draft);
      draft.modules[0].behavior.scenarios.find((s) => s.id === "aggregateCase").expectedPath = "condition:true";
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "kp-cases-"));
      t.after(() => fs.rmSync(work, { recursive: true, force: true }));
      const root = path.join(work, draft.name);
      const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
      const env = require("../scripts/verify-gui.cjs").testEnvironment(process.env, work);
      Object.assign(env, {
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(work, "cases.db"),
        AUTH_MODE: "jwt",
        JWT_SECRET: require("node:crypto").randomBytes(48).toString("hex"),
        NODE_ENV: "test",
        APP_ENV: "development",
        LOG_LEVEL: "silent",
      });
      const execute = (cwd, cmd, ...args) =>
        execFileSync(cmd, args, { cwd, env, stdio: "pipe", timeout: 120000 });
      for (const [i, args] of commands(plan(draft)).entries()) {
        if (args.includes("--module-options")) {
          const invalid = [...args],
            pos = invalid.indexOf("--module-options") + 1;
          const options = JSON.parse(invalid[pos]);
          const invalidPath = structuredClone(options);
          invalidPath.scenarios[1].expectedPath = "case:1";
          invalid[pos] = JSON.stringify(invalidPath);
          assert.throws(() => execute(root, ...cli, ...invalid));
          options.scenarios[0].facts.quantity = "not-an-integer";
          invalid[pos] = JSON.stringify(options);
          assert.throws(() => execute(root, ...cli, ...invalid));
          assert.equal(
            fs.existsSync(path.join(root, go ? "internal/modules/claim" : "src/modules/claim")),
            false,
          );
        }
        execute(i ? root : work, ...cli, ...args);
      }
      const regenerate = () => execute(root, ...cli, "generate");
      regenerate();
      const owned = path.join(
        root,
        go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js",
      );
      fs.appendFileSync(owned, "\n// Custom rule boundary.\n");
      const original = fs.readFileSync(owned);
      const checks = path.join(
        root,
        go
          ? "internal/modules/claim/scenarios_gen_test.go"
          : "src/modules/claim/tests/_generated/actions.test.js",
      );
      const runtimePath = path.join(
        root,
        go ? "internal/modules/claim/module_gen.go" : "src/modules/claim/_generated",
      );
      const inspect = (file) =>
        fs.statSync(file).isDirectory()
          ? fs.readdirSync(file).forEach((entry) => inspect(path.join(file, entry)))
          : assert.equal(fs.readFileSync(file).includes("fictionalCase"), false);
      inspect(runtimePath);
      assert.equal(fs.readFileSync(checks).includes("fictionalCase"), true, "Generated scenario missing");
      const run = () =>
        go
          ? execute(
              root,
              "go",
              "test",
              "-count=1",
              "-v",
              "-run",
              "TestBusinessScenarios",
              "./internal/modules/claim",
            )
          : execute(
              root,
              process.execPath,
              require.resolve("jest/bin/jest"),
              "--runInBand",
              "--silent",
              "--verbose",
              "src/modules/claim",
            );
      run();
      const source = require("../gui/project")(root, cli);
      const pathRuntime = path.join(root, go ? "internal/schema/workflow_rules.go" : "src/core/utils/workflow-policy.mjs");
      const support = fs.readFileSync(pathRuntime, "utf8");
      const oldPaths = support.replace(
        go ? "func (m Module) EvaluateRulePath(" : "export function evaluateRulePath(",
        go ? "func (m Module) previousEvaluation(" : "export function previousEvaluation(",
      );
      assert.notEqual(support, oldPaths);
      fs.writeFileSync(pathRuntime, oldPaths);
      try {
        const current = source.read(), unchanged = fs.readFileSync(checks);
        await assert.rejects(source.review(current.revision, current.design), /upgrade.*scenario/i);
        assert.throws(regenerate, (err) => /upgrade.*scenario/i.test(String(err.stderr)));
        assert.deepEqual(fs.readFileSync(checks), unchanged);
        assert.deepEqual(fs.readFileSync(owned), original);
      } finally {
        fs.writeFileSync(pathRuntime, support);
      }
      const helper = path.join(root, go ? "internal/schema/work.go" : "src/core/utils/workflow-policy.mjs");
      const fresh = fs.readFileSync(helper, "utf8");
      const stale = fresh.replace(go ? "type RuleScenario struct" : "export function evaluateRule", "legacy");
      assert.notEqual(fresh, stale);
      fs.writeFileSync(helper, stale);
      try {
        const instance = source.read(),
          fromFile = fs.readFileSync(checks);
        instance.design.modules.find((m) => m.name === "claim").behavior.scenarios[0].expected = "deny";
        await assert.rejects(source.review(instance.revision, instance.design), /upgrade.*scenario/i);
        assert.equal(source.read().revision, instance.revision);
        assert.deepEqual(fs.readFileSync(checks), fromFile);
      } finally {
        fs.writeFileSync(helper, fresh);
      }
      const edit = async (mutate) => {
        const { revision, design } = source.read();
        const mod = design.modules.find((m) => m.name === "claim");
        assert.equal(mod.behavior.workflowPolicy.version, 1);
        assert.ok(mod.behavior.scenarios.length);
        mutate(mod.behavior);
        const review = await source.review(revision, design);
        assert.equal(source.read().revision, revision);
        assert.ok(
          review.files.some((f) => f.path.endsWith(go ? "scenarios_gen_test.go" : "actions.test.js")),
        );
        source.apply(review.id);
        regenerate();
        assert.deepEqual(fs.readFileSync(owned), original);
        assert.equal(
          source.read().design.modules.find((m) => m.name === "claim").behavior.workflowPolicy.version,
          1,
        );
      };
      await edit((b) => (b.scenarios[0].expected = "deny"));
      assert.throws(
        run,
        (e) => (e.stdout.toString() + e.stderr.toString()).includes("positiveCase"),
        "A mismatched case must fail its generated test.",
      );
      await edit((b) => (b.scenarios[0].facts.quantity = -1));
      run();
      const denied = (b) => b.scenarios.find((s) => s.id === "explicitDenial");
      await edit((b) => (denied(b).facts.quantity = 3));
      assert.throws(run, (e) => {
        const output = e.stdout.toString() + e.stderr.toString();
        return ["explicitDenial", "case:1", "case:3"].every((value) => output.includes(value)) &&
          !output.includes("fictionalCase");
      }, "The generated test must reject an unexpected decision row even with the same denial.");
      await edit((b) => (denied(b).expectedPath = "case:3"));
      assert.equal(denied(source.read().design.modules.find((m) => m.name === "claim").behavior).expectedPath, "case:3");
      run();
      await edit((b) => delete b.scenarios);
      assert.equal(
        source.read().design.modules.find((m) => m.name === "claim").behavior.scenarios,
        undefined,
      );
      if (go) assert.ok(!fs.existsSync(checks));
      else assert.ok(!fs.readFileSync(checks).includes("fictionalCase"));
      run();
    },
  );

function libraryDraft() {
  const design = sample();
  const [source] = design.modules;
  const target = moduleSpec("request");
  target.fields = [
    field("total", "integer", true),
    field("reviewed", "boolean"),
    field("due", "dateOnly"),
    field("note", "string"),
  ];
  target.statuses = [];
  source.behavior.workflowPolicy.rules[0].onWrite = true;
  source.behavior.workflowPolicy.rules[0].start = "2026-01-01";
  design.modules.push(target);
  return { design, source, target };
}
test("scenario playback distinguishes mismatches, date clocks, null and no fact without exporting values", async () => {
  const { scenarioResult } = await import("../gui/web/rule-library.mjs");
  const m = sample().modules[0],
    { workflowPolicy, scenarios } = m.behavior;
  const before = structuredClone(m);
  assert.deepEqual(
    scenarios.map((s) => scenarioResult(m, s).matches),
    [true, true, true],
  );
  const mismatch = scenarioResult(m, { ...scenarios[0], expected: "deny" });
  assert.equal(mismatch.matches, false);
  assert.equal(mismatch.actual, "allow");
  assert.deepEqual(mismatch.trace, [{ field: "quantity", op: "gt", result: true }]);
  assert.equal(JSON.stringify(mismatch).includes("fictionalCase"), false);
  assert.equal(scenarioResult(m, { ...scenarios[2], at: "2026-12-22T00:00:00Z" }).actual, "allow");
  assert.deepEqual(m, before);
  workflowPolicy.rules[0].condition = { field: "quantity", op: "null" };
  assert.equal(scenarioResult(m, { ...scenarios[0], facts: { quantity: null } }).actual, "allow");
  assert.equal(scenarioResult(m, scenarios[1]).actual, "deny");
  m.lockedIndexes = ["quantity"];
  assert.throws(() => scenarioResult(m, scenarios[0]), /public|protected/i);
});
test("copying a rule remaps nested expressions into a local version without silently enforcing or importing examples", async () => {
  const { eligibleRules, copyRule } = await import("../gui/web/rule-library.mjs");
  const { design, target, source } = libraryDraft();
  source.fields.push(field("cost", "integer"), field("limit", "integer"));
  target.fields.push(field("tax", "integer"), field("maxCost", "integer"));
  source.behavior.workflowPolicy.rules[0].condition = {
    all: [
      { field: "quantity", calc: "add", withField: "cost", op: "lt", compareField: "limit" },
      { not: { any: [{ field: "verified", op: "eq", value: "false" }] } },
    ],
  };
  const before = structuredClone(design);
  const [item] = eligibleRules(design, target);
  assert.equal(item.module, "claim");
  assert.equal(item.rule.id, "positive");
  const mapping = { quantity: "total", cost: "tax", limit: "maxCost", verified: "reviewed" };
  const result = copyRule(design, target, item, { id: "underLimit", mapping });
  assert.deepEqual(result, {
    id: "underLimit",
    start: "2026-01-01",
    condition: {
      all: [
        { field: "total", calc: "add", withField: "tax", op: "lt", compareField: "maxCost" },
        { not: { any: [{ field: "reviewed", op: "eq", value: "false" }] } },
      ],
    },
  });
  assert.deepEqual(design, before);
  for (const altered of [
    { ...mapping, limit: "tax" },
    { ...mapping, verified: "note" },
    { ...mapping, extra: "total" },
    { ...mapping, cost: "" },
  ])
    assert.throws(
      () => copyRule(design, target, item, { id: "newRule", mapping: altered }),
      /map|field|distinct/i,
    );
  source.behavior.workflowPolicy.version++;
  assert.throws(() => copyRule(design, target, item, { id: "newRule", mapping }), /changed|reopen/i);
});
test("the rule library excludes protected, ambiguous, foreign, retired and IAM modules and blocks stale transfer", async () => {
  const { eligibleRules, copyRule } = await import("../gui/web/rule-library.mjs");
  for (const alter of [
    (_d, s) => (s.domain = "iam"),
    (_d, s) => (s.lockedViews = ["workflow"]),
    (_d, s) => (s.service = "unrelated"),
    (_d, s) => (s.lockedIndexes = ["quantity", "verified"]),
    (d, s) => d.modules.push(structuredClone(s)),
    (d, s) =>
      (d.architecture = { services: [], resources: [{ service: d.name, name: s.name, archived: true }] }),
    (d) => (d.architecture = { services: [{ name: d.name, archived: true }], resources: [] }),
    (_d, _s, t) => (t.domain = "iam"),
    (_d, _s, t) => (t.lockedViews = ["workflow"]),
  ]) {
    const { design, target, source } = libraryDraft();
    const item = eligibleRules(design, target)[0];
    alter(design, source, target);
    assert.deepEqual(eligibleRules(design, target), []);
    assert.throws(() => copyRule(design, target, item, { id: "clone", mapping: { quantity: "total" } }));
  }
  const { design, target, source } = libraryDraft();
  const unrelated = structuredClone(source);
  unrelated.service = "private";
  unrelated.behavior.workflowPolicy.rules[0].id = "privateRule";
  design.modules.push(unrelated);
  const rows = eligibleRules(design, target);
  assert.deepEqual(
    rows.map((r) => r.rule.id),
    ["positive", "check"],
  );
  assert.equal(JSON.stringify(rows).includes("fictionalCase"), false);
  target.behavior = {
    workflowPolicy: {
      version: 1,
      rules: [{ id: "positive", condition: { field: "total", op: "gt", value: "0" } }],
    },
  };
  assert.throws(
    () => copyRule(design, target, rows[0], { id: "positive", mapping: { quantity: "total" } }),
    /unique|exists|changed/i,
  );
});

test("line review withholds stale or untrusted scenarios while preserving valid public declarations", () => {
  const { publicDefinition } = require("../gui/source-inspector");
  for (const node of [true, false]) {
    const name = node ? "src/modules/claim/claim.spec.js" : "internal/modules/claim/claim.spec.json";
    const publish = (spec) =>
      publicDefinition(name, (node ? "module.exports = " : "") + JSON.stringify(spec));
    const valid = specOf(sample().modules[0]);
    assert.equal(publish(valid), true);
    for (const alter of [
      (spec) => (spec.scenarios[0].facts.oldField = "fictionalCase"),
      (spec) => (spec.fields.label.readPermission = "claims:private"),
      (spec) => (spec.fields.label.internal = true),
      (spec) => (spec.lockPublished = true),
      (spec) => (spec.domain = "iam"),
      (spec) => delete spec.workflowPolicy,
    ]) {
      const spec = structuredClone(valid);
      alter(spec);
      assert.equal(publish(spec), false);
    }
  }
});
test("typed fixtures preserve decimal amounts, enum values and UTC dates without coercing invalid numbers", () => {
  const m = sample().modules[0];
  m.fields.push(
    { ...field("amount", "decimal"), arg: "7,2" },
    { ...field("tier", "enum"), arg: "Basic,Gold" },
    { ...field("rate", "percentage"), arg: "6,2" },
    field("sampleId", "uuid"),
    field("when", "timestamp"),
  );
  const facts = m.behavior.scenarios[0].facts;
  Object.assign(facts, {
    amount: "12.00",
    rate: "100.00",
    tier: "Gold",
    sampleId: "c49794d1-91a0-4d12-9a25-0768d0be303c",
    when: "2026-12-24T00:00:00Z",
  });
  for (const runtime of ["node:sqlite", "go:sqlite"]) {
    assert.doesNotThrow(() => validateBehavior(m, runtime));
    for (const [key, value] of Object.entries({
      amount: "12.0",
      rate: "100.01",
      tier: "gold",
      sampleId: "x",
      when: "2026-02-31T01:02:03Z",
    })) {
      const copy = structuredClone(m);
      copy.behavior.scenarios[0].facts[key] = value;
      assert.throws(() => validateBehavior(copy, runtime), new RegExp(key));
    }
  }
});
test("the target policy keeps explicit denial rows and rejects incompatible enum fields", async () => {
  const { eligibleRules, copyRule, scenarioResult } = await import("../gui/web/rule-library.mjs");
  const { source, target, design } = libraryDraft();
  source.fields.push({ ...field("tier", "enum"), arg: "Basic,Gold" });
  target.fields.push(
    { ...field("level", "enum"), arg: "Basic,Gold" },
    { ...field("excluded", "enum"), arg: "Gold,Premium" },
  );
  source.behavior.workflowPolicy.rules.push({
    id: "access",
    match: "unique",
    condition: { any: ["Basic", "Gold"].map((value) => ({ all: [{ field: "tier", op: "eq", value }] })) },
    outcomes: ["deny", "allow"],
  });
  const item = eligibleRules(design, target).find((s) => s.rule.id === "access");
  assert.deepEqual(item.inputs[0].choices, ["level"]);
  const cloned = copyRule(design, target, item, { id: "localAccess", mapping: { tier: "level" } });
  target.behavior = { workflowPolicy: { version: 1, rules: [cloned] } };
  for (const [value, expected] of [
    ["Basic", "deny"],
    ["Gold", "allow"],
  ]) {
    const result = scenarioResult(target, {
      id: "check",
      rule: "localAccess",
      at: "2026-01-01T00:00:00Z",
      facts: { level: value },
      expected,
    });
    assert.equal(result.matches, true);
  }
});
