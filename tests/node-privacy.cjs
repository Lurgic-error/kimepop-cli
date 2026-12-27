const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { testEnvironment } = require("../scripts/verify-gui.cjs");
const node = [process.execPath, require.resolve("../bin/cli.js")];
const go = [process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO];

function write(root, rel, data) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  return file;
}
function digest(root) {
  const h = createHash("sha256");
  const files = fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile());
  for (const file of files.map((entry) => path.join(entry.parentPath, entry.name)).sort())
    h.update(path.relative(root, file)).update(fs.readFileSync(file));
  return h.digest("hex");
}
function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-node-privacy-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = testEnvironment(process.env, dir);
  const sentinel = "Private" + randomUUID().replaceAll("-", "");
  const source = path.join(dir, "sample");
  const filename = "src/modules/claim/claim.spec.js";
  const declaration = (spec) =>
    "// Generated service declaration.\nmodule.exports = " + JSON.stringify(spec, null, 2) + ";\n";
  const call = (command, cwd, ...args) => {
    const p = spawnSync(command[0], [...command.slice(1), ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 60000,
    });
    assert.ok(!p.error && p.signal === null, "CLI completed");
    assert.ok(
      ![dir, sentinel].some((marker) => (p.stdout + p.stderr).includes(marker)),
      "No folder or authored literal in either stream",
    );
    return p;
  };
  const run = (...args) => call(node, source, "privacy", ...args);
  const claim = {
    name: "claim",
    fields: {
      title: { type: "string", required: true, description: sentinel, example: sentinel },
      notes: { type: "string", default: sentinel },
      emailAddress: { type: "email", default: sentinel + "@example.invalid" },
      method: { type: "enum", values: [sentinel] },
      birth: "dateOnly",
      reminder: "timeOnly",
      createdOn: "date",
      verifiedAt: "timestamp",
      ttl: "duration",
      enabled: "boolean",
      quantity: "integer",
      value: "number",
      linkedSite: "url",
      total: "decimal(10,2)",
      percent: "percentage(6,3)",
      big: "bigInteger",
      zip: { type: "integer", min: 2, max: 3 },
      priority: { type: "string", maxLength: 5 },
      guid: { type: "string", immutable: true },
      reviewer: { type: "string", updatable: false },
      notesForAdmin: { type: "string", internal: true },
      passphrase: { type: "string", inputOnly: true },
      contactCode: {
        type: "string",
        classification: "restricted",
        readPermission: "claim:inspect",
        writePermission: "claim:saveCode",
        mask: "redact",
      },
      accessToken: { type: "secret" },
      lockedCode: { type: "encrypted" },
      labels: "string[]",
      profile: {
        type: "object",
        array: true,
        properties: {
          address: { type: "object", properties: { mobilePhone: "phone", zip: "integer" } },
          contacts: "email[]",
          fullName: "string",
        },
      },
      remarks: { type: "string", visibleWhen: { enabled: true } },
    },
  };
  function create(spec = claim) {
    write(source, "package.json", { name: "sample", kimepop: { database: "sqlite" } });
    fs.mkdirSync(path.join(source, "src/core"), { recursive: true });
    return write(source, filename, declaration(spec));
  }
  return { dir, source, filename, sentinel, claim, call, run, create, declaration };
}
function ok(p, label) {
  assert.equal(p.status, 0, label);
  assert.equal(p.stderr, "");
  return JSON.parse(p.stdout);
}
function rejected(p, label) {
  assert.equal(p.status, 1, label);
  assert.equal(p.stdout, "", "No partial JSON");
  assert.match(p.stderr, /Error|error/);
}
function expected(i) {
  return {
    title: "sample-" + i,
    notes: "sample-" + i,
    emailAddress: "sample-" + i + "@example.invalid",
    birth: "2026-04-27",
    reminder: "12:00:00",
    createdOn: "2026-04-27T00:00:00.000Z",
    verifiedAt: "2026-04-27T00:00:00.000Z",
    ttl: "24h",
    enabled: i % 2 === 1,
    quantity: i,
    value: i,
    linkedSite: "https://example.org",
    total: "1.00",
    percent: "1.000",
    big: "9007199254740993",
    ...(i === 2 || i === 3 ? { zip: i } : {}),
  };
}
test("Node privacy inventory lists checked nested declarations without samples, arrays and fixtures never echo authored literals", (t) => {
  const f = setup(t);
  f.create();
  const before = digest(f.source);
  const rows = ok(f.run("inventory"), "privacy inventory");
  assert.equal(rows.length, Object.keys(f.claim.fields).length + 5);
  assert.deepEqual(
    rows.map((row) => row.field),
    rows.map((row) => row.field).sort(),
  );
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), [
      "classification",
      "exported",
      "field",
      "mask",
      "module",
      "readPermission",
      "type",
      "writePermission",
    ]);
    assert.equal(row.module, "claim");
    assert.equal(row.exported, false);
  }
  const byName = Object.fromEntries(rows.map((row) => [row.field, row]));
  assert.deepEqual(byName.contactCode, {
    module: "claim",
    field: "contactCode",
    type: "string",
    classification: "restricted",
    readPermission: "claim:inspect",
    writePermission: "claim:saveCode",
    mask: "redact",
    exported: false,
  });
  for (const [path, category] of Object.entries({
    accessToken: "secret",
    lockedCode: "encrypted",
    birth: "suspected",
    title: "unclassified",
    "profile.address": "suspected",
    "profile.address.mobilePhone": "suspected",
    "profile.address.zip": "unclassified",
    "profile.contacts": "suspected",
    "profile.fullName": "suspected",
    passphrase: "input-only",
    notesForAdmin: "internal",
  }))
    assert.equal(byName[path]?.classification, category, path);
  assert.deepEqual(ok(f.run("fixtures", "claim"), "sample"), [expected(1)]);
  assert.deepEqual(ok(f.run("fixtures", "claim", "--count", "4"), "samples"), [1, 2, 3, 4].map(expected));
  assert.deepEqual(ok(f.call(node, f.source, "fixtures", "claim", "--count", "2"), "alias"), [
    expected(1),
    expected(2),
  ]);
  assert.equal(digest(f.source), before);
  assert.match(f.call(node, f.source, "privacy", "--help").stdout, /fixtures/);
});

test("pure privacy helpers consume only normalized inspectSnapshot modules and honor explicit bounds and IAM separation", (t) => {
  const f = setup(t);
  f.create();
  const { resolveProject } = require("../utils/project");
  const { inspectSnapshot } = require("../commands/inspect");
  const files = new Map(
    ["package.json", f.filename].map((file) => [file, { data: fs.readFileSync(path.join(f.source, file)) }]),
  );
  let modules;
  try {
    modules = inspectSnapshot(resolveProject(f.source), files).modules;
  } catch (error) {
    assert.fail(error.message.replaceAll(f.sentinel, "<redacted>").replaceAll(f.dir, "<private>"));
  }
  const { inventory, fixtures } = require("../commands/privacy");
  const input = JSON.stringify([...modules]);
  assert.deepEqual(fixtures(modules, "claim", 1), [expected(1)]);
  assert.equal(inventory(modules).length, Object.keys(f.claim.fields).length + 5);
  assert.equal(JSON.stringify([...modules]), input);
  const profile = modules.get("claim");
  const only = new Map([["ticket", { ...profile, fields: profile.fields.slice(0, 10) }]]);
  assert.equal(fixtures(only, "ticket", 10000).length, 10000);
  const refs = new Map([["claim/line", profile]]);
  assert.deepEqual(fixtures(refs, "claim.line"), [expected(1)]);
  for (const path of ["", ".", "claim//line", "claim..line", "../line", "line", "claim.Line"])
    assert.throws(() => fixtures(refs, path));
  for (const n of [-1, 0, "1", 0.1, Infinity, NaN, 10001, 10000])
    assert.throws(() => fixtures(modules, "claim", n));
  for (const profileKey of [{ domain: "iam" }, { iam: true }]) {
    assert.throws(
      () => fixtures(new Map([["claim", { ...profile, ...profileKey }]]), "claim", 1),
      /business module/i,
    );
  }
  assert.deepEqual(inventory(new Map()), []);
});

test("privacy rejects dynamic, ambiguous and linked source, invalid counts and unknown modules without printing partial data", (t) => {
  const f = setup(t);
  const file = f.create({ name: "claim", fields: { label: "string" } });
  const before = digest(f.source);
  for (const args of [
    ["fixtures", "claim", "--count", "0"],
    ["fixtures", "claim", "--count", "2.5"],
    ["fixtures", "claim", "--count", "-2"],
    ["fixtures", "claim", "--count", "10001"],
    ["fixtures", "claim", "--count", f.sentinel],
    ["fixtures", "claim", "--count", "2", "--count", "1"],
    ["inventory", "claim"],
    ["fixtures", "claim", "other"],
    ["fixtures", "claim.other"],
    ["fixtures", "../claim"],
  ])
    rejected(f.run(...args), args[0]);
  assert.equal(digest(f.source), before);
  const executed = path.join(f.dir, "executed");
  const body = "require('node:fs').writeFileSync(" + JSON.stringify(executed) + ",'no');\n";
  const spec = { name: "claim", fields: { title: "string", body: "text" } };
  for (const text of [
    body + f.declaration(spec),
    f.declaration(spec) + body,
    'module.exports = {"name":"claim","fields":{"code":"integer","code":"string"}};',
    'module.exports = {"name":"claim","fields":{"customer":"string","CUSTOMER":"string"}};',
    f.declaration({ ...spec, name: "other" }),
    f.declaration({ name: "claim", fields: { title: f.sentinel } }),
    f.declaration({ name: "claim", fields: { title: { type: "string", classification: f.sentinel } } }),
    Buffer.alloc(1024 * 1024 + 1, 0x20),
  ]) {
    fs.writeFileSync(file, text);
    rejected(f.run("inventory"), "unsafe declaration");
    assert.equal(fs.existsSync(executed), false, "project JS was never executed");
  }
  fs.writeFileSync(file, f.declaration(spec));
  const other = write(f.dir, "claim.spec.js", f.declaration(spec));
  fs.unlinkSync(file);
  fs.symlinkSync(other, file);
  rejected(f.run("fixtures", "claim"), "linked declaration");
  fs.unlinkSync(file);
  fs.linkSync(other, file);
  rejected(f.run("inventory"), "shared inode");
  fs.unlinkSync(file);
  fs.writeFileSync(file, f.declaration(spec));
  write(f.source, "src/modules/claim/other.spec.js", f.declaration(spec));
  rejected(f.run("inventory"), "ambiguous source");
});

test(
  "paired Go and Node generated services agree on privacy inventory and synthetic scalar fixtures before and after editing source",
  {
    skip: !go[0] && "requires KIMEPOP_GUI_TEST_GO or KIMEPOP_GO",
    timeout: 180000,
  },
  (t) => {
    const f = setup(t);
    const { staticNodeSpec } = require("../gui/source-inspector");
    const results = [];
    for (const command of [go, node]) {
      const native = command === go;
      const label = native ? "Go" : "Node";
      const root = native ? path.join(f.dir, "native") : f.source;
      function create(cwd, ...args) {
        assert.equal(f.call(command, cwd, ...args).status, 0, label + " " + args[0]);
      }
      const inspect = (...args) => ok(f.call(command, root, "privacy", ...args), label + " privacy " + args[0]);
      create(f.dir, "new", path.basename(root), "--db", "sqlite");
      create(
        root,
        "m",
        "claim",
        "-f",
        [
          "label:string!",
          "email:email",
          "active:boolean",
          "units:integer",
          "cost:number",
          "rate:decimal(12,2)",
          "ratio:percentage(6,3)",
          "large:bigInteger",
          "occurred:date",
          "posted:timestamp",
          "calendar:dateOnly",
          "hour:timeOnly",
          "website:url",
          "interval:duration",
          "settings:object(mobilePhone:phone,addresses:object(city:string)[],tags:string[])[]",
          "category:enum(one,two)",
          "categories:string[]",
        ].join(","),
      );
      const collect = () => {
        const before = digest(root);
        const inventory = inspect("inventory");
        const fixtures = inspect("fixtures", "claim", "--count", "3");
        assert.equal(fixtures.length, 3);
        assert.equal(fixtures[0].label, "sample-1");
        assert.equal(fixtures[2].units, 3);
        for (const name of [
          "settings",
          "category",
          "categories",
          "hiddenCode",
          "internalNote",
          "locked",
          "sensitive",
        ])
          assert.ok(!Object.hasOwn(fixtures[0], name), name);
        assert.equal(
          inventory.find((row) => row.field === "settings.mobilePhone")?.classification,
          "suspected",
        );
        assert.equal(digest(root), before, "no source mutation");
        return { inventory, fixtures };
      };
      const fresh = collect();
      const file = native ? "internal/modules/claim/claim.spec.json" : f.filename;
      const raw = fs.readFileSync(path.join(root, file), "utf8");
      const spec = JSON.parse(native ? raw : staticNodeSpec(raw).json);
      Object.assign(spec.fields, {
        label: { type: "string", required: true, description: f.sentinel, example: f.sentinel },
        category: { type: "enum", values: [f.sentinel, "other"] },
        notes: { type: "string", default: f.sentinel },
        locked: { type: "string", immutable: true },
        internalNote: { type: "string", internal: true },
        hiddenCode: { type: "string", inputOnly: true },
        sensitive: {
          type: "string",
          classification: "restricted",
          readPermission: "claim:inspect",
          writePermission: "claim:saveCode",
          mask: "last4",
        },
        useCode: { type: "string", pattern: "^[0-9]+$" },
        minCode: { type: "string", minLength: 10 },
        counter: { type: "number", min: 2, max: 2 },
      });
      write(root, file, native ? spec : f.declaration(spec));
      const changed = collect();
      assert.equal(changed.fixtures[0].notes, "sample-1");
      assert.deepEqual(
        changed.fixtures.map((row) => row.counter),
        [undefined, 2, undefined],
      );
      assert.equal(changed.inventory.find((row) => row.field === "sensitive").classification, "restricted");
      const result = { fresh, changed };
      results.push(result);
    }
    assert.deepEqual(results[1], results[0]);
  },
);

test("the privacy command reads only the project manifest and checked declarations even with data files in module folders", (t) => {
  const f = setup(t);
  const file = f.create({ name: "claim", fields: { label: "string" } });
  for (const rel of [
    ".env",
    "sample.sqlite",
    "src/modules/claim/records.json",
    "src/modules/claim/seed/users.json",
    "src/modules/claim/index.js",
    "src/core/db/index.js",
  ])
    write(f.source, rel, f.sentinel);
  const { run } = require("../commands/privacy");
  const allowed = new Set([file, path.join(f.source, "package.json")]);
  const scanned = new Set();
  const inspect = (file) => {
    if (typeof file !== "string") return;
    const full = path.resolve(file);
    if (full.startsWith(f.source + path.sep)) {
      scanned.add(full);
      if (!allowed.has(full)) throw Error("Unexpected file access");
    }
  };
  for (const method of ["readFileSync", "openSync"]) {
    const real = fs[method];
    t.mock.method(fs, method, function (file, ...args) {
      inspect(file);
      return real.call(this, file, ...args);
    });
  }
  const output = [];
  t.mock.method(console, "log", (message) => output.push(JSON.parse(message)));
  const cwd = process.cwd();
  try {
    process.chdir(f.source);
    run("inventory");
    run("fixtures", "claim");
  } finally {
    process.chdir(cwd);
  }
  assert.ok([...scanned].every((file) => allowed.has(file)));
  assert.equal(scanned.size, 2);
  assert.equal(output[0].length, 1);
  assert.deepEqual(output[1], [{ label: "sample-1" }]);
});

test("Node privacy serves business children with IAM installed and refuses account fixtures or untrusted preset edits", (t) => {
  const f = setup(t);
  function create(cwd, ...args) {
    assert.equal(f.call(node, cwd, ...args).status, 0, args[0]);
  }
  create(f.dir, "new", "sample", "--db", "sqlite");
  create(f.source, "add-iam");
  create(f.source, "m", "claim", "-f", "label:string!");
  create(f.source, "add-sub-module", "claim", "line", "-f", "detail:string!,tags:string[]");
  const before = digest(f.source);
  const entries = ok(f.run("inventory"), "IAM inventory");
  assert.deepEqual(
    [...new Set(entries.map((row) => row.module))],
    ["claim", "claim/line", "roles", "sessions", "users"],
  );
  const expected = [{ detail: "sample-1" }];
  assert.deepEqual(ok(f.run("fixtures", "claim/line"), "business child"), expected);
  assert.deepEqual(ok(f.run("fixtures", "claim.line"), "dotted business child"), expected);
  for (const name of ["users", "roles", "sessions"]) rejected(f.run("fixtures", name), "IAM module");
  assert.equal(digest(f.source), before);
  const dir = path.join(f.source, "src/modules/users");
  const filename = path.join(
    dir,
    fs.readdirSync(dir).find((name) => name.endsWith(".spec.js")),
  );
  const sentinel = path.join(f.dir, "executed");
  fs.appendFileSync(filename, "\nrequire('node:fs').writeFileSync(" + JSON.stringify(sentinel) + ",'no');\n");
  rejected(f.run("inventory"), "edited IAM preset");
  assert.equal(fs.existsSync(sentinel), false);
});

test(
  "the designer's 42 types, 35 array options and 34 nested options yield the same declaration inventory on both services",
  {
    skip: !go[0] && "requires KIMEPOP_GUI_TEST_GO or KIMEPOP_GO",
    timeout: 180000,
  },
  async (t) => {
    const f = setup(t);
    const { blank, field, moduleSpec, available, scalarOnly, plan, commands } = await import(
      "../gui/web/design.mjs"
    );
    const args = { objectId: "Legacy", enum: "draft,active", ref: "product" };
    for (const [definition] of require("./field-values.json")) {
      const [, type, arg] = definition.match(/^(\w+)(?:\((.*)\))?$/);
      if (arg) args[type] = arg;
    }
    const make = (type, prefix, array = false) => {
      const result = { ...field(prefix + type[0].toUpperCase() + type.slice(1), type), array };
      if (args[type]) result.arg = args[type];
      if (type === "object") result.properties = [field("label", "string")];
      return result;
    };
    const results = [];
    for (const runtime of ["go", "node"]) {
      const project = {
        ...blank(),
        name: "catalog" + runtime,
        runtime,
        database: "sqlite",
        nodeDatabase: "sqlite",
      };
      const root = path.join(f.dir, project.name);
      for (const name of ["product", "supplier"])
        project.modules.push({ ...moduleSpec(name), fields: [field("title", "string", true)] });
      const top = available(project, 0);
      const arrays = top.filter((type) => !scalarOnly.includes(type));
      const nested = available(project, 1);
      assert.deepEqual([top.length, arrays.length, nested.length], [42, 35, 34]);
      project.modules.push({
        ...moduleSpec("parcel"),
        fields: [
          ...top.map((type) => make(type, "test")),
          ...arrays.map((type) => make(type, "list", true)),
          { ...field("profile", "object"), properties: nested.map((type) => make(type, "entry")) },
          {
            ...field("lines", "object"),
            array: true,
            properties: nested.map((type) => make(type, "entry", true)),
          },
        ],
      });
      const cli = runtime === "go" ? go : node;
      for (const [i, argv] of commands(plan(project)).entries())
        assert.equal(f.call(cli, i ? root : f.dir, ...argv).status, 0, runtime + " stage " + i);
      const inventory = ok(f.call(cli, root, "privacy", "inventory"), runtime + " catalog inventory");
      const rows = inventory.filter((row) => row.module === "parcel");
      const types = rows.filter((row) => /^test[^.]+$/.test(row.field)).map((row) => row.type);
      assert.deepEqual(types.sort(), [...top].sort());
      const fixtures = ok(
        f.call(cli, root, "privacy", "fixtures", "parcel", "--count", "2"),
        runtime + " catalog fixtures",
      );
      const names = [
        "String",
        "Email",
        "Integer",
        "Number",
        "Boolean",
        "Date",
        "DateOnly",
        "TimeOnly",
        "Timestamp",
        "Decimal",
        "Percentage",
        "BigInteger",
        "Url",
        "Duration",
      ]
        .map((type) => "test" + type)
        .sort();
      for (const row of fixtures) assert.deepEqual(Object.keys(row).sort(), names);
      results.push({ inventory, fixtures });
    }
    assert.deepEqual(results[1], results[0]);
  },
);

test("short declarations cannot inflate normalization samples beyond the bounded source size", (t) => {
  const f = setup(t);
  const spec = { name: "claim", fields: { label: { type: "string", minLength: 1024 * 1024 + 1 } } };
  f.create(spec);
  rejected(f.run("inventory"), "unbounded sample expansion");
});

test("inspectDeclarations checks the saved snapshot, refuses duplicate identities and protects the source boundary", (t) => {
  const f = setup(t);
  const { inspectionFiles } = require("../gui/project");
  const { resolveProject } = require("../utils/project");
  const { inspectDeclarations, fixtures } = require("../commands/privacy");
  const spec = { name: "claim", fields: { label: "string", kind: "enum(internal,external)" } };
  const file = f.create(spec);
  const project = resolveProject(f.source);
  const original = inspectionFiles(f.source);
  function denied(files = original) {
    assert.throws(
      () => inspectDeclarations(project, files),
      (error) => !error.message.includes(f.sentinel) && !error.message.includes(f.dir),
    );
  }
  const before = inspectDeclarations(project, original);
  assert.deepEqual(fixtures(before, "claim"), [{ label: "sample-1" }]);
  assert.equal(project.readSpec, undefined, "the caller’s source object is not a shared cache");
  fs.writeFileSync(file, f.declaration({ ...spec, description: f.sentinel }));
  denied();
  assert.doesNotThrow(() => inspectDeclarations(project, inspectionFiles(f.source)));
  fs.writeFileSync(file, 'module.exports = {"name":"claim","fields":{"label":"string","Label":"integer"}};');
  denied(inspectionFiles(f.source));
  fs.writeFileSync(file, f.declaration(spec));
  const extra = write(
    f.source,
    "src/modules/other/other.spec.js",
    f.declaration({ name: "other", fields: { title: "string" } }),
  );
  denied();
  const changed = inspectionFiles(f.source);
  assert.equal(inspectDeclarations(project, changed).size, 2);
  fs.unlinkSync(extra);
  denied(changed);
  const elsewhere = write(f.dir, "other.spec.js", f.declaration(spec));
  fs.unlinkSync(file);
  fs.symlinkSync(elsewhere, file);
  denied();
  fs.unlinkSync(file);
  fs.linkSync(elsewhere, file);
  denied();
});

test("no modules and no eligible public fields produce explicit empty results, without substitutes", (t) => {
  const f = setup(t);
  const file = f.create({
    name: "claim",
    fields: {
      typeChoice: { type: "enum", values: [f.sentinel] },
      members: "integer[]",
      staff: { type: "string", internal: true },
      constrained: { type: "string", pattern: "^sample-(1|2)$" },
    },
  });
  const before = digest(f.source);
  assert.deepEqual(ok(f.run("fixtures", "claim", "--count", "2"), "no eligible fields"), [{}, {}]);
  assert.equal(digest(f.source), before);
  fs.unlinkSync(file);
  assert.deepEqual(ok(f.run("inventory"), "no declarations"), []);
  rejected(f.run("fixtures", "claim"), "unknown module");
});
