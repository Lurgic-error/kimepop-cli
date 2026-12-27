const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const node = [process.execPath, require.resolve("../bin/cli.js")];
const go = [process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO];
const { testEnvironment } = require("../scripts/verify-gui.cjs");

function put(root, rel, value) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}
function digest(root) {
  const out = createHash("sha256");
  const files = fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile());
  for (const file of files.map((entry) => path.join(entry.parentPath, entry.name)).sort())
    out.update(path.relative(root, file)).update(fs.readFileSync(file));
  return out.digest("hex");
}
const declaration = (spec) =>
  "// Public declarations only.\nmodule.exports = " + JSON.stringify(spec, null, 2) + ";\n";
const base = { name: "claim", fields: { title: "string!" } };
const result = (module, changes = []) => ({
  module,
  changes,
  compatible: changes.every((row) => row.compatible),
});
const change = (path, kind = "changed", compatible = false) => ({ path, change: kind, compatible });
function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-spec-diff-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = testEnvironment(process.env, dir);
  const privateValue = "Hidden" + randomUUID().replaceAll("-", "");
  function call(cmd, cwd, ...args) {
    const p = spawnSync(cmd[0], [...cmd.slice(1), ...args], { cwd, env, encoding: "utf8", timeout: 60000 });
    assert.ok(!p.error && p.signal === null, "CLI completed");
    assert.ok(
      ![dir, privateValue].some((s) => (p.stdout + p.stderr).includes(s)),
      "No folder or authored value in results",
    );
    return p;
  }
  const source = path.join(dir, "sample");
  const spec = "src/modules/claim/claim.spec.js";
  function create() {
    put(source, ".kimepop/state.json", {});
    put(source, "package.json", { name: "sample", kimepop: { database: "sqlite" } });
    fs.mkdirSync(path.join(source, "src/core"), { recursive: true });
    put(source, spec, declaration(base));
    put(source, "before.json", base);
  }
  const diff = (key = "claim", file = "before.json", ...extra) =>
    call(node, source, "spec-diff", key, file, ...extra);
  return { dir, source, privateValue, call, spec, create, diff };
}

test("Node spec-diff prints JSON, detects incompatible changes, never prints values and does not change source", (t) => {
  const f = setup(t);
  f.create();
  function check(current, expected) {
    put(f.source, f.spec, declaration(current));
    const original = digest(f.source);
    const p = f.diff();
    assert.equal(p.status, expected.compatible ? 0 : 1, "spec-diff exit status");
    assert.deepEqual(JSON.parse(p.stdout), expected);
    assert.equal(digest(f.source), original);
  }
  check(base, result("claim"));
  check(
    { name: "claim", fields: { note: "text", title: { type: "string", required: true } } },
    result("claim", [change("fields.note", "added", true)]),
  );
  check(
    {
      name: "claim",
      fields: { code: { type: "string", required: true, description: f.privateValue } },
      description: f.privateValue,
    },
    result("claim", [
      change("fields.code", "added"),
      change("fields.title", "removed"),
      change("description"),
      change("display"),
    ]),
  );
  // A module folder key can differ from the file's inflected stem.
  const invoices = { name: "invoices", singular: "bill", plural: "invoices", fields: { amount: "number!" } };
  put(f.source, "src/modules/invoices/bill.spec.js", declaration(invoices));
  put(f.source, "invoices.json", invoices);
  assert.deepEqual(JSON.parse(f.diff("invoices", "invoices.json").stdout), result("invoices"));
  assert.equal(f.diff("bill", "invoices.json").status, 1);
  assert.match(f.call(node, f.source, "--help").stdout, /spec-diff/);
});

test("shared comparison parser rejects duplicate members, accessors, ambiguity and non-data without exposing values", async () => {
  const { readComparisonJSON, validateOpenAPI } = await import("../gui/web/api-diff.mjs");
  assert.equal(typeof readComparisonJSON, "function");
  assert.deepEqual(readComparisonJSON(JSON.stringify(base)), base);
  assert.throws(() => validateOpenAPI(base), /OpenAPI/);
  for (const raw of [
    '{"title":1,"\\u0074itle":2}',
    '{"A":{},"a":{}}',
    '{"field":{"title":"a","title":"b"}}',
    Array(4),
    { value: NaN },
  ])
    assert.throws(() => readComparisonJSON(raw));
  let ran = false;
  assert.throws(() =>
    readComparisonJSON({
      get title() {
        ran = true;
        return "unsafe";
      },
    }),
  );
  assert.equal(ran, false);
});

test("compare specs reports sorted field paths and module settings, including nested and conditional fields", async () => {
  const { compareSpecs, parseBaseline, baselineBytes } = await import("../gui/web/spec-diff.mjs");
  assert.equal(baselineBytes, 1024 * 1024);
  const previous = {
    name: "line",
    domain: "claim",
    fields: {
      label: "string!",
      owner: { type: "ref", to: "team" },
      address: { type: "object", properties: { number: "integer", street: "string" } },
      retire: "text",
    },
    description: "prior-only",
    permissions: { read: "line:read" },
    statuses: ["draft", "active"],
  };
  const current = {
    name: "line",
    domain: "claim",
    fields: {
      quantity: "integer",
      label: { type: "string", required: true },
      owner: { to: "team", type: "ref" },
      address: { type: "object", properties: { street: "string!", number: "integer" } },
      approvals: "ref(team)[]",
      confirmed: { type: "boolean", required: true },
      amount: { type: "integer", computed: { op: "add", args: ["quantity", "quantity"] } },
      invoice: { type: "string", requiredWhen: { confirmed: true } },
      code: { type: "string", unique: true },
    },
    description: "current-only",
    permissions: { read: "line:review" },
    statuses: ["draft", "approved"],
  };
  const before = JSON.stringify(previous),
    after = JSON.stringify(current);
  const expected = result("claim/line", [
    change("fields.address"),
    change("fields.amount", "added"),
    change("fields.approvals", "added"),
    change("fields.code", "added"),
    change("fields.confirmed", "added"),
    change("fields.invoice", "added"),
    change("fields.quantity", "added", true),
    change("fields.retire", "removed"),
    change("description"),
    change("permissions"),
    change("statuses"),
  ]);
  assert.deepEqual(compareSpecs("claim.line", parseBaseline(before), current), expected);
  assert.deepEqual(compareSpecs("claim/line", previous, parseBaseline(after)), expected);
  assert.ok(!JSON.stringify(expected).includes("only"));
  assert.equal(before, JSON.stringify(previous));
  assert.equal(after, JSON.stringify(current));
  assert.deepEqual(
    compareSpecs("claim", base, {
      ...base,
      fields: { title: { type: "string", required: true, array: false }, memo: "text" },
    }),
    result("claim", [change("fields.memo", "added", true)]),
  );
  const old = {
    ...base,
    fields: { ...base.fields, lines: "object(count:integer!,unit:enum(one,two))[]", price: "decimal(12,2)!" },
  };
  const next = {
    ...base,
    fields: {
      title: "string!",
      lines: {
        type: "object",
        array: true,
        properties: { unit: { type: "enum", values: ["one", "two"] }, count: "integer!" },
      },
      price: { type: "decimal", precision: 12, scale: 2, required: true },
    },
  };
  assert.deepEqual(compareSpecs("claim", old, next), result("claim"));
});

test("baseline and compare are bounded, reject mismatches and return only public diagnostics", async () => {
  const { compareSpecs, parseBaseline, baselineBytes } = await import("../gui/web/spec-diff.mjs");
  const marker = "Hidden" + randomUUID().replaceAll("-", "");
  function invalid(fn) {
    assert.throws(fn, (e) => !e.message.includes(marker));
  }
  for (const raw of [
    "",
    marker + "{",
    "null",
    "[]",
    '{"name":"claim","name":"claim","fields":{}}',
    '{"name":"claim","fields":{"code":"text","\\u0063ode":"string"}}',
    '{"name":"claim","fields":{"code":"text","Code":"string"}}',
    '{"name":"claim","fields":{"code":{"type":"number","max":1e999}}}',
    '{"name":"claim","fields":{"code":{"type":"integer","max":9007199254740993}}}',
    '{"name":"claim","fields":{"__proto__":"string"}}',
    '{"name":"claim","fields":[]}',
    JSON.stringify({ ...base, imports: [marker] }),
    JSON.stringify({ ...base, description: "📝".repeat(baselineBytes / 4) }),
    '{"name":"claim","fields":{},"rules":' + "[".repeat(66) + "0" + "]".repeat(66) + "}",
  ])
    invalid(() => parseBaseline(raw));
  for (const key of ["", "../claim", "claim.", "a//claim", "claim..line", "claim\\note", "other"])
    invalid(() => compareSpecs(key, base, base));
  for (const invalidSpec of [
    { ...base, name: marker },
    { ...base, [marker]: 1 },
    { ...base, fields: { title: { type: marker } } },
    { ...base, fields: { title: { type: "string", required: marker } } },
    { ...base, fields: { title: { type: "string", requiredWhen: [] } } },
    {
      ...base,
      fields: { title: { type: "object", properties: { name: { type: "string", unique: marker } } } },
    },
    { ...base, fields: { title: "unknown" } },
  ])
    invalid(() => compareSpecs("claim", base, invalidSpec));
  const disguised = { ...base };
  let accessor = false;
  Object.defineProperty(disguised, "description", {
    get() {
      accessor = true;
      return marker;
    },
    enumerable: true,
  });
  invalid(() => compareSpecs("claim", base, disguised));
  assert.equal(accessor, false);
});

test("ordered composite index keys are significant while options and field object key ordering is immaterial", async () => {
  const { compareSpecs } = await import("../gui/web/spec-diff.mjs");
  const ordered = {
    name: "line",
    fields: { first: "integer", last: "integer" },
    indexes: [{ fields: { first: 1, last: -1 }, options: { name: "byName", unique: true } }],
  };
  const same = {
    ...ordered,
    fields: { last: "integer", first: "integer" },
    indexes: [{ options: { unique: true, name: "byName" }, fields: { first: 1, last: -1 } }],
  };
  assert.deepEqual(compareSpecs("line", ordered, same), result("line"));
  const swapped = structuredClone(same);
  swapped.indexes[0].fields = { last: -1, first: 1 };
  assert.deepEqual(compareSpecs("line", ordered, swapped), result("line", [change("indexes")]));
  for (const index of [null, {}, { fields: [] }, { fields: {} }, { fields: { first: 0 } }]) {
    assert.throws(() => compareSpecs("line", ordered, { ...ordered, indexes: [index] }));
  }
});

test("Node spec-diff rejects unavailable, ambiguous and linked inputs without evaluating project code", (t) => {
  const f = setup(t);
  f.create();
  const command = path.join(f.dir, "executed");
  const body = "require('node:fs').writeFileSync(" + JSON.stringify(command) + ",'no');\n";
  const current = path.join(f.source, f.spec);
  const baseline = put(f.source, "snapshots/claim.json", base);
  assert.deepEqual(JSON.parse(f.diff("claim", "snapshots/claim.json").stdout), result("claim"));
  const outside = put(f.dir, "outside.json", base);
  fs.symlinkSync(outside, path.join(f.source, "linked.json"));
  fs.linkSync(outside, path.join(f.source, "hard.json"));
  fs.symlinkSync(f.dir, path.join(f.source, "external"));
  function rejected(...args) {
    const p = f.diff(...args);
    assert.equal(p.status, 1);
    assert.equal(p.stdout.trim(), "");
    assert.match(p.stderr, /Error/);
    assert.equal(fs.existsSync(command), false);
  }
  const before = digest(f.source);
  for (const file of [
    "../outside.json",
    outside,
    baseline,
    "external/outside.json",
    "hard.json",
    "linked.json",
    "snapshots/../before.json",
    "before.txt",
    ".kimepop/state.json",
  ])
    rejected("claim", file);
  for (const key of ["../claim", "other", "claiM", "claim.", "claim//line", "claim/../claim", "claim\\line"])
    rejected(key);
  assert.equal(before, digest(f.source));
  for (const text of [
    JSON.stringify({ ...base, name: f.privateValue }),
    "[" + f.privateValue,
    '{"name":"claim","fields":{},"name":"claim"}',
    body + declaration(base),
  ]) {
    put(f.source, "invalid.json", text);
    rejected("claim", "invalid.json");
  }
  fs.writeFileSync(path.join(f.source, "invalid.json"), Buffer.alloc(1024 * 1024 + 1, 0x20));
  rejected("claim", "invalid.json");
  for (const code of [
    body + declaration(base),
    declaration(base) + body,
    declaration({ ...base, fields: { title: { type: f.privateValue } } }),
    declaration({ ...base, name: "other" }),
    'module.exports = {"name":"claim","fields":{"title":"string!","title":"string!"}};',
  ]) {
    fs.writeFileSync(current, code);
    rejected();
  }
  const other = put(f.dir, "copy.spec.js", declaration(base));
  fs.unlinkSync(current);
  fs.symlinkSync(other, current);
  rejected();
  fs.unlinkSync(current);
  fs.linkSync(other, current);
  rejected();
  fs.unlinkSync(current);
  fs.writeFileSync(current, declaration(base));
  put(f.source, "src/modules/claim/duplicate.spec.js", declaration(base));
  rejected();
});

test("the comparison catalog includes all 42 generated field types and reports optional references for review", async () => {
  const { compareSpecs } = await import("../gui/web/spec-diff.mjs");
  const { types } = await import("../gui/web/design.mjs");
  const names = Object.keys(require("../utils/spec").FIELD_TYPES);
  assert.equal(names.length, 42);
  assert.deepEqual([...types].sort(), [...names].sort());
  const declarations = {
    enum: { values: ["a", "b"] },
    objectId: { ref: "Legacy" },
    ref: { to: "project" },
    object: { properties: { note: "string" } },
    polymorphicRef: { targets: ["one", "two"] },
    sequence: { numbering: { format: "{number}", start: 1 } },
  };
  const fields = { ...base.fields };
  for (const type of names) {
    const exact = ["money", "quantity", "decimal", "percentage"].includes(type);
    fields["sample" + type] = { type, ...declarations[type], ...(exact && { precision: 12, scale: 2 }) };
  }
  const spec = { ...base, fields };
  assert.deepEqual(compareSpecs("claim", spec, spec), result("claim"));
  assert.deepEqual(
    compareSpecs("claim", base, spec),
    result(
      "claim",
      names
        .slice()
        .sort()
        .map((type) => change("fields.sample" + type, "added", type !== "ref")),
    ),
  );
});

test(
  "fresh Go and Node services agree on spec-diff for current and nested declarations",
  {
    skip: !go[0] && "requires KIMEPOP_GUI_TEST_GO or KIMEPOP_GO",
    timeout: 180000,
  },
  async (t) => {
    const f = setup(t);
    const { compareSpecs } = await import("../gui/web/spec-diff.mjs");
    const { staticNodeSpec } = require("../gui/source-inspector");
    const generated = path.join(f.dir, "native");
    const services = [
      { id: "node", cmd: node, root: f.source, filename: f.spec },
      { id: "go", cmd: go, root: generated, filename: "internal/modules/claim/claim.spec.json" },
    ];
    const read = (cmd, file) => {
      const body = fs.readFileSync(file, "utf8");
      return JSON.parse(cmd === node ? staticNodeSpec(body).json : body);
    };
    function assertReport(p, expected, label) {
      assert.equal(p.status, expected.compatible ? 0 : 1, label + " exit status");
      assert.ok(p.stdout.startsWith("{"), label + " provided a report");
      assert.deepEqual(JSON.parse(p.stdout), expected, label);
    }
    for (const { cmd, root, id, filename } of services) {
      function run(cwd, ...args) {
        const p = f.call(cmd, cwd, ...args);
        assert.equal(p.status, 0, id + " " + args[0]);
      }
      run(f.dir, "new", path.basename(root), "--db", "sqlite");
      run(root, "m", "customer", "-f", "name:string!");
      run(root, "m", "claim", "-f", "title:string!");
      for (const [key, file] of [
        ["claim", filename],
        ["claim/line", filename.replace("claim.spec", "line/line.spec")],
      ]) {
        if (key !== "claim") run(root, "add-sub-module", "claim", "line", "-f", "body:string!");
        const original = read(cmd, path.join(root, file));
        put(root, "baseline.json", original);
        const alias = cmd === node ? key.replace("/", ".") : key;
        const args = ["spec-diff", alias, "baseline.json"];
        assertReport(f.call(cmd, root, ...args), result(key), id + " " + key + " fresh");
        put(root, "baseline.json", { ...original, description: "older" });
        assertReport(
          f.call(cmd, root, ...args),
          result(key, [change("description")]),
          id + " " + key + " changed",
        );
      }
    }

    const withFields = (fields, options = {}) => ({
      ...base,
      ...options,
      fields: { ...base.fields, ...fields },
    });
    const options = { name: "byLabel", unique: true };
    const indexed = (keys) => withFields({ code: "string" }, { indexes: [{ fields: keys, options }] });
    const price = { price: "decimal(18,2)!", count: "integer!" };
    const computed = {
      type: "decimal",
      precision: 24,
      scale: 2,
      computed: { op: "multiply", args: ["price", "count"], version: 1 },
    };
    const cases = [
      ["unchanged", base, withFields({ title: { type: "string", required: true, array: false } }), []],
      ["optional", base, withFields({ note: "text" }), [change("fields.note", "added", true)]],
      ["required", base, withFields({ active: "boolean!" }), [change("fields.active", "added")]],
      [
        "conditional",
        withFields({ paid: "boolean" }),
        withFields({ paid: "boolean", code: { type: "string", requiredWhen: { paid: true } } }),
        [change("fields.code", "added")],
      ],
      [
        "unique",
        base,
        withFields({ code: { type: "string", unique: true } }),
        [change("fields.code", "added")],
      ],
      ["reference", base, withFields({ customerId: "ref(customer)" }), [change("fields.customerId", "added")]],
      [
        "computed",
        withFields(price),
        withFields({ ...price, total: computed }),
        [change("fields.total", "added")],
      ],
      [
        "nested",
        withFields({ contact: "object(note:text)" }),
        withFields({ contact: "object(note:text!)" }),
        [change("fields.contact")],
      ],
      ["removed", withFields({ note: "text" }), base, [change("fields.note", "removed")]],
      [
        "settings",
        base,
        { ...base, description: "saved", bulk: false },
        [change("bulk"), change("description")],
      ],
      ["locked actions", base, { ...base, actions: [] }, [change("actions")]],
      ["ordered index", indexed({ title: 1, code: -1 }), indexed({ code: -1, title: 1 }), [change("indexes")]],
    ];
    for (const [label, before, current, rows] of cases) {
      const expected = result("claim", rows);
      assert.deepEqual(compareSpecs("claim", before, current), expected, label + " shared comparison");
      for (const { id, cmd, root, filename } of services) {
        put(root, filename, cmd === node ? declaration(current) : current);
        put(root, "baseline.json", before);
        const snapshot = digest(root);
        assertReport(f.call(cmd, root, "spec-diff", "claim", "baseline.json"), expected, id + " " + label);
        assert.equal(digest(root), snapshot, label + " unchanged service");
      }
    }
  },
);

test("spec-diff rejects short declarations with disproportionate sample padding before normalization", (t) => {
  const f = setup(t);
  f.create();
  put(f.source, "before.json", {
    name: "claim",
    fields: { title: { type: "string", minLength: 1024 * 1024 + 1 } },
  });
  const p = f.diff();
  assert.equal(p.status, 1);
  assert.equal(p.stdout, "");
});
