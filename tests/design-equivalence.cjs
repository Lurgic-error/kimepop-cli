// Opt-in acceptance check. Both CLI launchers and the actual GUI host must
// agree on every file, including generated tests, manifests and permissions.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { unzipSync } = require("fflate");
const host = require("../gui/server");
const cli = require.resolve("../bin/cli.js");
const binary = process.env.KIMEPOP_GO;
const enabled = { skip: binary ? false : "Set KIMEPOP_GO to the freshly built Go CLI." };
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function model(runtime, database) {
  const { field, moduleSpec, starter, exact, types } = await import("../gui/web/design.mjs");
  // A portable design stores one choice per runtime. A Go-only driver
  // must not overwrite the independent, still valid Node.js selection.
  const d = { ...starter(), runtime, database };
  if (runtime === "node") d.nodeDatabase = database;
  const product = d.modules[0];
  product.statuses = ["draft", "issued", "voided"];
  product.fields[3].options = { default: 0, min: 0 };
  Object.assign(product.fields[2], { type: "decimal", arg: "12,2" });
  product.fields.push(
    { ...field("surcharge", "decimal", true), arg: "12,2" },
    { ...field("total", "decimal"), arg: "13,2" },
  );
  product.behavior = {
    bulk: false,
    permissions: { read: "inventory:read" },
    computed: { total: { op: "add", args: ["price", "surcharge"], version: 1 } },
    transitions: { draft: ["issued", "voided"], issued: ["voided"], voided: [] },
    customActions: {
      requestReview: {
        builtin: "publish",
        target: "collection",
        from: [],
        to: [],
        event: "REVIEW_REQUESTED",
        path: "request-review",
        method: "POST",
        permission: "inventory:submit",
      },
    },
  };
  const all = moduleSpec("sample");
  all.statuses = [...product.statuses];
  for (const type of types) {
    const f = field("sample" + type[0].toUpperCase() + type.slice(1), type);
    if (exact.includes(type)) f.arg = "12,2";
    if (type === "enum") f.arg = "local,remote";
    if (type === "ref")
      Object.assign(f, { arg: "category", options: { onArchive: "restrict", onDelete: "restrict" } });
    if (type === "polymorphicRef") f.arg = "category,supplier";
    if (type === "object")
      Object.assign(f, {
        array: true,
        properties: [field("label"), { ...field("notes", "text"), array: true }],
      });
    if (type === "sequence")
      Object.assign(f, {
        numbering: { gapless: true, reserveUntil: "issued", voidOn: "voided" },
        options: { format: "DOC-{fiscalYear}-{number}", width: 6, fiscalMonth: 7 },
      });
    all.fields.push(f);
  }
  d.modules.push(all, { ...moduleSpec("product/line"), fields: [field("label", "string", true)] });
  return d;
}

function inventory(archive) {
  const bytes = unzipSync(archive);
  return Object.fromEntries(
    Object.keys(bytes)
      .sort()
      .map((name) => [name, digest(bytes[name])]),
  );
}

async function compare(t, input) {
  const { plan, readDesign } = await import("../gui/web/design.mjs");
  const text = JSON.stringify(input);
  const declaration = plan(readDesign(text));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-entry-check-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = await host({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const res = await fetch(origin + "/generate", {
    method: "POST",
    headers: { origin, connection: "close", "content-type": "application/json" },
    body: JSON.stringify(declaration),
  });
  if (!res.ok) assert.fail("GUI generation · " + res.status + " · " + (await res.text()));
  const gui = inventory(new Uint8Array(await res.arrayBuffer()));
  assert.ok(Object.keys(gui).length > 20);
  const env = { ...process.env, KIMEPOP_NODE_CLI: cli };
  fs.writeFileSync(path.join(dir, "input.json"), text, { flag: "wx", mode: 0o600 });
  for (const [name, bin, args] of [
    ["go", binary, []],
    ["node", process.execPath, [cli]],
  ]) {
    const zip = name + ".zip";
    execFileSync(bin, args.concat("build-design", "input.json", "-o", zip), {
      cwd: dir,
      env,
      timeout: 240000,
      stdio: "pipe",
    });
    const actual = inventory(fs.readFileSync(path.join(dir, zip)));
    const paths = new Set([...Object.keys(gui), ...Object.keys(actual)]);
    const different = [...paths].filter((k) => actual[k] !== gui[k]);
    assert.deepEqual(different, [], name + " CLI differs at " + different.length + " files");
  }
  assert.equal(fs.readFileSync(path.join(dir, "input.json"), "utf8"), text);
  t.diagnostic(Object.keys(gui).length + " matching file paths and contents");
}

for (const runtime of ["go", "node"]) {
  const vendors = runtime === "go" ? ["sqlserver", "oracle"] : [];
  for (const driver of ["sqlite", "postgres", "mysql", "mongodb", ...vendors]) {
    test(
      runtime + " " + driver + " type catalogue and policies through GUI and both CLIs",
      enabled,
      async (t) => {
        const d = await model(runtime, driver);
        const sample = d.modules.find((m) => m.name === "sample");
        assert.equal(new Set(sample.fields.map((f) => f.type)).size, 42);
        if (vendors.includes(driver)) {
          const { plan } = await import("../gui/web/design.mjs");
          // The standard document adapters do not provide managed files, field
          // encryption or sequence storage. Check every unsupported choice
          // separately before comparing all the supported fields.
          const unsupported = ["file", "image", "document", "encrypted", "sequence"];
          const untouched = sample.fields;
          sample.fields = untouched.filter((f) => !unsupported.includes(f.type));
          assert.equal(sample.fields.length, 37);
          for (const type of unsupported) {
            sample.fields.push(untouched.find((f) => f.type === type));
            assert.throws(() => plan(d), /Choose PostgreSQL, SQLite, MySQL or MongoDB/);
            sample.fields.pop();
          }
        }
        await compare(t, d);
      },
    );
  }
}
for (const file of fs
  .readdirSync(path.join(__dirname, "../docs/designs"))
  .filter((name) => name.endsWith(".kimepop.json"))
  .sort()) {
  test("reference design " + file + " through GUI and both CLIs", enabled, async (t) => {
    const design = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/designs", file), "utf8"));
    await compare(t, design);
  });
}
