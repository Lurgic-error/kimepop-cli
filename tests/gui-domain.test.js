const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

const fixture = require("./domain-fixture.cjs");

test("behavior options refuse malformed, privileged and incompatible settings", async () => {
  const { plan } = await import("../gui/web/design.mjs");
  for (const change of [
    { iam: true },
    { basePath: "unsafe/path" },
    { permissions: { update: "*" } },
    { actions: ["sqlite"] },
    { indexes: [{ fields: { missing: 1 } }] },
    { computed: { total: { op: "add", args: ["price", "total"], version: 1 } } },
    { transitions: { draft: ["invalid"] } },
    { customActions: { remove: { event: "DROP", set: { password: "now" } } } },
  ]) {
    const d = await fixture();
    Object.assign(d.modules[0].behavior, change);
    assert.throws(() => plan(d), JSON.stringify(change));
  }
});

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"]) {
  test(runtime + " generators persist visual rules and re-open a safe staged revision", async (t) => {
    const { plan, commands } = await import("../gui/web/design.mjs");
    const d = await fixture(runtime),
      go = runtime === "go";
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-domain-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const dir = path.join(cwd, d.name);
    const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
    const run = (cwd, ...args) =>
      execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, encoding: "utf8", stdio: "pipe" });
    const args = commands(plan(d));
    assert.ok(args[1].includes("--module-options"));
    for (const [i, argv] of args.entries()) run(i ? dir : cwd, ...argv);
    const workspace = require("../gui/project")(dir, cli);
    const read = workspace.read();
    const mod = read.design.modules[0],
      b = mod.behavior;
    assert.equal(b.basePath, "bills");
    assert.equal(b.customActions.stageOptions.builtin, "workflow");
    assert.equal(b.customActions.nextStages.builtin, "transitions");
    assert.equal(b.customActions.nextStages.input, undefined);
    assert.equal(b.customActions.requestReview.event, "REVIEW_REQUESTED");
    if (go) assert.equal(b.auditTrail, true);
    assert.equal(mod.fields.find((f) => f.name === "issuedAt").options.dynamicDefault, "now");
    assert.equal(mod.fields.find((f) => f.name === "issuedOn").options.dynamicDefault, "today");
    assert.equal(mod.fields.find((f) => f.name === "reference").options.dynamicDefault, "uuid");
    assert.deepEqual(b.computed.total.args, ["quantity", "price"]);
    assert.deepEqual(b.indexes[0].fields, { code: 1, quantity: -1 });
    assert.deepEqual(b.transitions.ready, ["paid"]);
    assert.equal(b.permissions.update, "billing:edit");
    assert.ok(!b.actions.includes("delete"));
    assert.equal(b.customActions.finalize.event, "FINALIZED");
    assert.deepEqual(b.customActions.finalize.input, { note: { type: "string", required: true } });
    assert.deepEqual(b.customActions.finalize.set, { memo: "input.note", checked: true, checkedAt: "now" });
    assert.equal(b.customActions.amend.set.quantity, "input.units");
    assert.deepEqual(b.customActions.escalate.set.priority, { literal: "high" });
    assert.deepEqual(b.customActions.reprioritize.input.level.values, ["low", "normal", "high"]);
    if (!go) {
      const options = ["--fields", "region:string!,code:string!", "--module-options"];
      const query = { fields: { region: 1, code: 1 } };
      for (const scope of [
        ["add-module", "shelf"],
        ["add-sub-module", "invoice", "shelf"],
      ]) {
        run(dir, ...scope, ...options, JSON.stringify({ indexes: [query] }), "--dry-run");
        run(
          dir,
          ...scope,
          ...options,
          JSON.stringify({ indexes: [{ ...query, options: { unique: true } }] }),
          "--dry-run",
        );
      }
      const { invoiceFieldRules } = require(path.join(dir, "src/modules/invoice/_generated/fieldRules.js"));
      const row = {
        reference: "f34fc065-f147-4d38-b92f-308bdb020aaf",
        issuedOn: "2025-11-29",
        issuedAt: "2025-11-29T00:00:00.000Z",
        code: "abc",
        quantity: 3,
        price: "4.12",
        total: "99.00",
      };
      invoiceFieldRules(row);
      assert.equal(row.total, "12.36");
    }
    b.customActions.finalize.set.checked = false;
    b.basePath = "invoices-v2";
    b.transitions.ready.push("draft");
    b.actions = b.actions.filter((name) => name !== "update");
    delete b.permissions.update;
    b.indexes[0].fields = { quantity: -1, code: 1 };
    const review = await workspace.review(read.revision, read.design);
    assert.ok(review.files.length);
    assert.equal(workspace.read().design.modules[0].behavior.basePath, "bills");
    const result = workspace.apply(review.id);
    const saved = result.design.modules[0].behavior;
    assert.equal(saved.basePath, "invoices-v2");
    assert.equal(saved.customActions.finalize.set.checked, false);
    assert.deepEqual(saved.transitions.ready, ["paid", "draft"]);
    assert.deepEqual(Object.keys(saved.indexes[0].fields), ["quantity", "code"]);
    assert.ok(!saved.actions.includes("update"));
    run(dir, "generate");
    const reopen = workspace.read(),
      module = reopen.design.modules[0];
    module.behavior.initialStatus = "paid";
    module.behavior.actions = module.behavior.actions.filter((k) => k !== "changeStatus");
    workspace.apply((await workspace.review(reopen.revision, reopen.design)).id);
    const extra = workspace.read(),
      updated = extra.design.modules[0];
    updated.statuses.push("settled");
    updated.behavior.transitions.settled = [];
    const savedExtra = workspace.apply((await workspace.review(extra.revision, extra.design)).id);
    assert.equal(savedExtra.design.modules[0].behavior.initialStatus, "paid");
    assert.ok(!savedExtra.design.modules[0].behavior.actions.includes("changeStatus"));
    if (!go) {
      fs.appendFileSync(path.join(dir, "src/modules/invoice/controllers/index.js"), "\n// authored\n");
      const authored = workspace.read();
      authored.design.modules[0].behavior.actions.push("update");
      await assert.rejects(workspace.review(authored.revision, authored.design), /authored/);
      assert.doesNotMatch(
        fs.readFileSync(path.join(dir, "src/modules/invoice/controllers/index.js"), "utf8"),
        /updateInvoice/,
      );
    }
    if (go) {
      fs.unlinkSync(path.join(dir, "internal/schema/defaults.go"));
      const beforeUpgrade = workspace.read();
      await assert.rejects(workspace.review(beforeUpgrade.revision, beforeUpgrade.design), /Upgrade/);
      workspace.apply((await workspace.review(beforeUpgrade.revision, beforeUpgrade.design, "upgrade")).id);
      assert.ok(fs.existsSync(path.join(dir, "internal/schema/defaults.go")));
    }
    const hook = path.join(
      dir,
      go
        ? "internal/modules/invoice/action_stageOptions.go"
        : "src/modules/invoice/actions/stageOptions/stageOptions.hook.js",
    );
    fs.appendFileSync(hook, "\n// authored hook marker\n");
    run(dir, "generate");
    assert.match(fs.readFileSync(hook, "utf8"), /authored hook marker/);
    assert.throws(() =>
      run(dir, "m", "other", "-f", "code:string", "--module-options", '{"permissions":{"create":"*"}}'),
    );
  });
}

test("an invalid behavior import cannot break an editor or grant access", async () => {
  const { readDesign, plan } = await import("../gui/web/design.mjs");
  const d = await fixture();
  d.modules[0].behavior.permissions.read = "*";
  assert.throws(() => readDesign(JSON.stringify(d)), /permission/);
  delete d.modules[0].behavior.permissions.read;
  d.modules[0].fields[3].options = { default: 5 };
  assert.throws(() => plan(d), /formula|default/);
});

test("calculated writes preserve decimal precision, explicit rounding and dates", () => {
  const { calculate } = require("../templates/core/utils/formulas");
  const run = (op, args, rounding = "exact") => {
    const row = { ...args };
    calculate(row, [{ name: "result", op, args: Object.keys(row), scale: 2, version: 1, rounding }], Error);
    assert.equal(row.metadata.formulaVersions.result, 1);
    return row.result;
  };
  assert.equal(run("add", ["9007199254740992.34", "0.67"]), "9007199254740993.01");
  assert.equal(run("subtract", ["0.01", "0.11"]), "-0.10");
  assert.equal(run("multiply", ["0.25", 0]), "0.00");
  assert.equal(run("divide", [-1, 8], "halfEven"), "-0.12");
  assert.equal(run("divide", [-1, 8], "halfUp"), "-0.13");
  assert.equal(run("divide", [1, 3], "truncate"), "0.33");
  assert.equal(run("sum", [[1, "2.12", "-1.12"]]), "2.00");
  assert.equal(run("if", [false, 0, "1.23"]), "1.23");
  assert.equal(run("addDays", ["2024-02-28", 1]), "2024-02-29");
  assert.throws(() => run("addDays", ["2023-02-29", 1]), /Cannot calculate/);
  assert.throws(() => run("divide", [1, 0]), /Cannot calculate/);
  assert.throws(() => run("divide", [1, 3]), /Cannot calculate/);
});
test("action assignments refuse undeclared, hidden and incompatible targets", async () => {
  const { plan } = await import("../gui/web/design.mjs");
  const d = await fixture();
  plan(d);
  for (const assignment of [
    { price: "input.note" },
    { total: 1 },
    { memo: "input.unbound" },
    { status: "input.note" },
    { checked: 1 },
    { memo: "actor" },
    { memo: { literal: "secret" } },
    { note: "input.note" },
  ]) {
    const bad = structuredClone(d);
    bad.modules[0].behavior.customActions.finalize.set = assignment;
    assert.throws(() => plan(bad));
  }
  const m = d.modules[0];
  m.fields.find((f) => f.name === "memo").options = { updatable: false };
  assert.throws(() => plan(d));
});

test("hidden source fields stay out of assignment options and writes", async () => {
  const { describeBehavior, patchBehavior } = require("../gui/domain-project");
  const { plan } = await import("../gui/web/design.mjs");
  const d = await fixture();
  const mod = d.modules[0],
    fields = Object.fromEntries(mod.fields.map((f) => [f.name, { type: f.type }]));
  fields.checked.internal = true;
  const spec = { fields, customActions: mod.behavior.customActions };
  delete mod.behavior;
  describeBehavior(spec, mod);
  assert.ok(mod.lockedViews.includes("actions"));
  assert.deepEqual(mod.lockedAssignments, ["checked"]);
  const open = { ...spec, customActions: {} },
    next = { name: mod.name, statuses: mod.statuses, fields: mod.fields };
  describeBehavior(open, next);
  const attempt = structuredClone(next);
  attempt.behavior = { customActions: { finalize: spec.customActions.finalize } };
  d.modules = [attempt];
  assert.throws(() => plan(d), /writable/);
  delete attempt.lockedAssignments;
  assert.throws(() => patchBehavior({ spec: open, mod: next }, attempt, fields), /writable/);
});

test("built-in actions accept only bounded declarative operations", async () => {
  const { plan } = await import("../gui/web/design.mjs");
  const d = await fixture();
  plan(d);
  for (const [key, change] of [
    ["stageOptions", { target: "record" }],
    ["stageOptions", { method: "POST" }],
    ["stageOptions", { event: "BOGUS" }],
    ["stageOptions", { set: { quantity: 5 } }],
    ["nextStages", { method: "POST" }],
    ["nextStages", { target: "collection" }],
    ["nextStages", { event: "FORGED" }],
    ["nextStages", { permission: "*" }],
    ["nextStages", { input: { stage: { type: "string" } } }],
    ["requestReview", { input: { code: { type: "string" } } }],
    ["requestReview", { permission: "*" }],
    ["requestReview", { builtin: "unsafe" }],
  ]) {
    const bad = structuredClone(d);
    Object.assign(bad.modules[0].behavior.customActions[key], change);
    assert.throws(() => plan(bad));
  }
});

async function combination(runtime, database) {
  const { blank, moduleSpec, field } = await import("../gui/web/design.mjs");
  const module = moduleSpec("batch");
  module.fields = [
    field("region", "string", true),
    field("code", "string", true),
    field("serial", "integer", true),
  ];
  module.behavior = { indexes: [{ fields: { region: 1, code: -1 }, options: { unique: true } }] };
  return {
    ...blank(),
    name: "inventory",
    runtime,
    database,
    nodeDatabase: runtime === "node" ? database : "mongodb",
    modules: [module],
  };
}

test("composite indexes respect driver capabilities in GUI plans and CLI arguments", async () => {
  const { commands, plan } = await import("../gui/web/design.mjs");
  for (const driver of [
    "go:mysql",
    "go:mongodb",
    "node:sqlite",
    "node:postgres",
    "node:mysql",
    "go:postgres",
    "go:sqlite",
    "node:mongodb",
    "go:sqlserver",
    "go:oracle",
  ]) {
    const design = await combination(...driver.split(":"));
    const index = design.modules[0].behavior.indexes[0];
    if (["go:sqlserver", "go:oracle"].includes(driver)) {
      assert.throws(() => plan(design), /composite indexes/i);
      continue;
    }
    const args = commands(plan(design))[1];
    assert.deepEqual(JSON.parse(args[args.indexOf("--module-options") + 1]).indexes, [index], driver);
    for (const opt of [{ unique: false }, undefined]) {
      index.options = opt;
      assert.doesNotThrow(() => plan(design), driver);
    }
  }
});

test("extended adapter query indexes stay in source when other behavior changes", async () => {
  const { describeBehavior, patchBehavior } = require("../gui/domain-project");
  const d = await combination("node", "mysql");
  const mod = d.modules[0];
  delete mod.behavior;
  const indexes = [{ fields: { code: 1 }, options: { sparse: true } }];
  const spec = { fields: { code: { type: "string", index: true } }, indexes };
  describeBehavior(spec, mod, d);
  assert.deepEqual(mod.lockedViews, ["indexes"]);
  const changes = structuredClone(mod);
  changes.behavior = { basePath: "outlets" };
  patchBehavior({ spec, mod }, changes, spec.fields);
  assert.equal(spec.basePath, "outlets");
  assert.equal(spec.fields.code.index, true);
  assert.deepEqual(spec.indexes, indexes);
  changes.behavior.indexes = [];
  await assert.rejects(async () => patchBehavior({ spec, mod }, changes, spec.fields), /protected/);
});

if (process.env.KIMEPOP_GUI_TEST_GO)
  for (const database of ["mysql", "mongodb"]) {
    test(
      "Go " + database + " composite combinations survive new generation, upgrade and source review",
      async (t) => {
        const { commands, plan } = await import("../gui/web/design.mjs");
        const d = await combination("go", database);
        d.modules[0].fields[2].options = { index: true };
        const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-combination-"));
        t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
        const dir = path.join(cwd, d.name);
        const cli = [process.env.KIMEPOP_GUI_TEST_GO];
        for (const [i, args] of commands(plan(d)).entries())
          execFileSync(cli[0], args, { cwd: i ? dir : cwd, stdio: "pipe" });
        const workspace = require("../gui/project")(dir, cli);
        const state = workspace.read();
        const original = d.modules[0].behavior.indexes;
        assert.deepEqual(state.design.modules[0].behavior.indexes, original);
        assert.equal(state.design.modules[0].fields.find((f) => f.name === "serial").options.index, true);
        const managed = path.join(dir, "internal/documentdb/managed.go");
        fs.unlinkSync(managed);
        const legacy = workspace.read();
        await assert.rejects(
          workspace.review(legacy.revision, legacy.design),
          /upgrade.*unique combinations/i,
        );
        const upgrade = await workspace.review(legacy.revision, legacy.design, "upgrade");
        workspace.apply(upgrade.id);
        assert.match(fs.readFileSync(managed, "utf8"), /func ValidateCombinations/);
        const current = workspace.read();
        current.design.modules[0].behavior.indexes[0].fields = { code: 1, serial: 1 };
        const review = await workspace.review(current.revision, current.design);
        assert.deepEqual(workspace.read().design.modules[0].behavior.indexes, original);
        workspace.apply(review.id);
        assert.deepEqual(
          workspace.read().design.modules[0].behavior.indexes,
          current.design.modules[0].behavior.indexes,
        );
        const spec = JSON.parse(fs.readFileSync(path.join(dir, "internal/modules/batch/batch.spec.json")));
        assert.equal(spec.fields.serial.index, true);
        assert.deepEqual(spec.indexes, current.design.modules[0].behavior.indexes);
      },
    );
  }

test("protected fields cannot be added to unique combinations by forging an editable design", async () => {
  const { describeBehavior, patchBehavior } = require("../gui/domain-project");
  const { plan } = await import("../gui/web/design.mjs");
  const d = await combination("go", "mysql");
  const mod = d.modules[0];
  const spec = {
    fields: {
      region: { type: "string", readPermission: "region:finance" },
      code: "string",
      serial: "integer",
    },
  };
  const changes = structuredClone(mod);
  delete mod.behavior;
  describeBehavior(spec, mod, d);
  assert.deepEqual(mod.lockedIndexes, ["region"]);
  d.modules[0] = { ...mod, behavior: changes.behavior };
  assert.throws(() => plan(d), /scalar index/);
  assert.throws(() => patchBehavior({ spec, mod }, changes, spec.fields), /public fields/);
});

test("enum assignments bind only the complete current declaration and named constants", async () => {
  const { plan } = await import("../gui/web/design.mjs");
  const d = await fixture();
  plan(d);
  for (const expr of [
    { literal: "unknown" },
    { literal: "normal", other: true },
    "normal",
    "actor",
    3,
    true,
  ]) {
    const copy = structuredClone(d);
    copy.modules[0].behavior.customActions.escalate.set.priority = expr;
    assert.throws(() => plan(copy));
  }
  for (const values of [["low", "high"], ["low", "normal", "high", "other"], "low,normal,high", undefined]) {
    const copy = structuredClone(d);
    copy.modules[0].behavior.customActions.reprioritize.input.level.values = values;
    assert.throws(() => plan(copy));
  }
});

test("record query mappings require permitted scalar fields and enabled list access", async () => {
  const { plan } = await import("../gui/web/design.mjs");
  for (const runtime of ["go", "node"]) {
    const design = await fixture(runtime);
    const module = design.modules[0];
    const action = (module.behavior.customActions.invoiceLookup = {
      builtin: "records",
      target: "query",
      method: "GET",
      path: "by-code",
      permission: "invoice:lookup",
      from: [],
      to: [],
      projection: { filters: { refCode: "code" }, columns: { units: "quantity" }, limit: 5 },
    });
    assert.doesNotThrow(() => plan(design));
    const original = structuredClone(action);
    for (const change of [
      { limit: 0 },
      { limit: 51 },
      { limit: 2.1 },
      { columns: {} },
      { filters: {} },
      { filters: { cost: "price" } },
      { columns: { leak: "unknown" } },
      { columns: { constructor: "code" } },
      { filters: { accessToken: "code" } },
      { filters: { first: "code", second: "code" } },
      { filters: { refCode: "code" }, orderBy: "code" },
    ]) {
      action.projection = { ...original.projection, ...change };
      assert.throws(() => plan(design), JSON.stringify(change));
    }
    action.projection = original.projection;
    module.behavior.actions = module.behavior.actions.filter((name) => name !== "list");
    assert.throws(() => plan(design), /list/i);
  }
});

test("record query source validator rejects projection of private or non-list fields", () => {
  const { normalizeSpec } = require("../utils/spec");
  const raw = {
    name: "invoice",
    fields: { code: "string", quantity: "integer" },
    customActions: {
      receipt: {
        builtin: "records",
        target: "query",
        method: "GET",
        permission: "invoice:receipt",
        projection: { filters: { refCode: "code" }, columns: { units: "quantity" }, limit: 10 },
      },
    },
  };
  const spec = normalizeSpec(raw);
  const swagger = require("../generators/swagger").generateSwagger(spec);
  assert.match(swagger, /invoice:receipt and invoice:read/);
  assert.match(swagger, /truncated/);
  assert.match(swagger, /units/);
  for (const [name, opts] of [
    ["quantity", { internal: true }],
    ["quantity", { inList: false }],
    ["quantity", { inputOnly: true }],
    ["quantity", { array: true }],
    ["code", { inList: false }],
    ["code", { filterable: false }],
  ]) {
    const copy = structuredClone(raw);
    copy.fields[name] = { type: raw.fields[name], ...opts };
    assert.throws(() => normalizeSpec(copy), /public scalar|public, scalar/i);
  }
});

if (process.env.KIMEPOP_GUI_TEST_GO)
  test("Go record queries require upgrading an old generated runtime", async (t) => {
    const { commands, plan } = await import("../gui/web/design.mjs");
    const d = await fixture("go");
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-record-query-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const root = path.join(cwd, d.name),
      cli = process.env.KIMEPOP_GUI_TEST_GO;
    for (const [i, args] of commands(plan(d)).entries())
      execFileSync(cli, args, { cwd: i ? root : cwd, stdio: "pipe" });
    const workspace = require("../gui/project")(root, [cli]);
    const oldRuntime = path.join(root, "internal/application/actions.go");
    fs.unlinkSync(oldRuntime);
    const query = {
      builtin: "records",
      target: "query",
      method: "GET",
      permission: "invoice:receipt",
      path: "receipt",
      from: [],
      to: [],
      projection: { filters: { refCode: "code" }, columns: { units: "quantity" }, limit: 10 },
    };
    const before = workspace.read();
    before.design.modules[0].behavior.customActions.receipt = query;
    await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*record quer/i);
    const legacy = workspace.read();
    const upgrade = await workspace.review(legacy.revision, legacy.design, "upgrade");
    workspace.apply(upgrade.id);
    const current = workspace.read();
    current.design.modules[0].behavior.customActions.receipt = query;
    const preview = await workspace.review(current.revision, current.design);
    workspace.apply(preview.id);
    assert.deepEqual(workspace.read().design.modules[0].behavior.customActions.receipt, query);
    assert.match(fs.readFileSync(oldRuntime, "utf8"), /projectRecords/);
  });

test("record query staging rechecks original field restrictions after a forged design", async () => {
  const { describeBehavior, patchBehavior } = require("../gui/domain-project");
  for (const [key, option] of [
    ["code", "filterable"],
    ["quantity", "inList"],
  ]) {
    const m = (await fixture()).modules[0];
    delete m.behavior;
    const fields = Object.fromEntries(m.fields.map((f) => [f.name, { type: f.type }]));
    fields[key][option] = false;
    const spec = { fields };
    describeBehavior(spec, m);
    const next = structuredClone(m);
    delete next.lockedFilters;
    delete next.lockedColumns;
    next.behavior = {
      customActions: {
        receipt: {
          builtin: "records",
          target: "query",
          method: "GET",
          permission: "invoice:receipt",
          path: "receipt",
          from: [],
          to: [],
          projection: { filters: { refCode: "code" }, columns: { units: "quantity" }, limit: 10 },
        },
      },
    };
    assert.throws(() => patchBehavior({ spec, mod: m }, next, fields), /query/i);
  }
});
