const test = require("node:test");
const assert = require("node:assert/strict");
const { unzipSync, strFromU8 } = require("fflate");
const gui = require("../gui/server");
for (const runtime of ["node", ...(process.env.KIMEPOP_GO ? ["go"] : [])]) {
  test(
    runtime + " generates independent services with IAM and rejects cross-storage references",
    async (t) => {
      const { starter, plan, readDesign } = await import("../gui/web/design.mjs");
      const d = { ...starter(), runtime, database: "sqlite", iam: "standalone" };
      d.modules[2].service = "vendors";
      const compiled = plan(readDesign(JSON.stringify(d)));
      assert.equal(compiled.iam, "standalone");
      const server = await gui({ port: "0", chooseFolder: null });
      t.after(() => server.close());
      const origin = "http://127.0.0.1:" + server.address().port;
      async function generate(body) {
        const res = await fetch(origin + "/generate", {
          method: "POST",
          body: JSON.stringify(body),
          headers: { origin, "Content-Type": "application/json" },
        });
        if (!res.ok) assert.fail(await res.text());
        return unzipSync(new Uint8Array(await res.arrayBuffer()));
      }
      const zip = await generate(compiled);
      const root = d.name + "/services/";
      const base = runtime === "go" ? "internal/modules/" : "src/modules/";
      for (const [svc, mod] of [
        [d.name, "product"],
        ["vendors", "supplier"],
        ["identity", "roles"],
      ])
        assert(
          Object.keys(zip).some((name) => name.startsWith(root + svc + "/" + base + mod + "/")),
          svc,
        );
      const permissions = JSON.parse(strFromU8(zip[root + "identity/.kimepop/consumer-permissions.json"]));
      assert.ok(
        permissions.includes("product:read") &&
          permissions.includes("supplier:create") &&
          !permissions.includes("*"),
      );
      d.modules[0].fields.push({
        name: "supplier",
        type: "ref",
        arg: "supplier",
        required: false,
        array: false,
      });
      assert.throws(() => plan(d), /service/);
      d.modules[0].fields.pop();
      delete d.modules[2].service;
      d.iam = "embedded";
      const embedded = await generate(plan(d));
      assert(Object.keys(embedded).some((name) => name.startsWith(d.name + "/" + base + "roles/")));
    },
  );
}

for (const runtime of ["node", ...(process.env.KIMEPOP_GO ? ["go"] : [])]) {
  test(runtime + " workspace CLI builds a saved GUI design and refuses overwrites", async (t) => {
    const fs = require("node:fs"),
      path = require("node:path"),
      os = require("node:os");
    const { execFileSync } = require("node:child_process");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-workspace-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { starter } = await import("../gui/web/design.mjs");
    const draft = { ...starter(), runtime, iam: "standalone", database: "sqlite" };
    const cli = require.resolve("../bin/cli");
    const run = () =>
      execFileSync(
        runtime === "go" ? process.env.KIMEPOP_GO : process.execPath,
        [...(runtime === "go" ? [] : [cli]), "build-design", "input.json"],
        { cwd: dir, stdio: "pipe", env: { ...process.env, KIMEPOP_NODE_CLI: cli } },
      );
    fs.writeFileSync(dir + "/input.json", JSON.stringify(draft));
    run();
    const file = dir + "/" + draft.name + ".zip";
    const original = fs.readFileSync(file);
    const zip = unzipSync(original);
    const roles = JSON.parse(
      strFromU8(zip[draft.name + "/services/identity/.kimepop/consumer-permissions.json"]),
    );
    assert.ok(roles.includes("product:create"));
    assert.throws(run, /already exists/);
    assert.deepEqual(fs.readFileSync(file), original);
    fs.writeFileSync(dir + "/input.json", JSON.stringify({ ...draft, name: "../unsafe" }));
    assert.throws(run);
  });
}

test("IAM placement refuses reserved modules before touching a project", async (t) => {
  const { starter, plan } = await import("../gui/web/design.mjs");
  const draft = { ...starter(), runtime: "go", database: "sqlite", iam: "embedded" };
  draft.modules[0].name = "sessions";
  assert.throws(() => plan(draft), /IAM already owns sessions/);
  draft.iam = "standalone";
  assert.throws(() => plan(draft), /reserved for IAM/);
});

test("embedding IAM into existing source refuses an authored auth directory", async (t) => {
  const fs = require("node:fs"),
    path = require("node:path"),
    os = require("node:os");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-iam-scope-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cli = [process.execPath, require.resolve("../bin/cli")];
  require("node:child_process").execFileSync(cli[0], [cli[1], "new", "store", "--db", "mongodb"], {
    cwd: root,
    stdio: "pipe",
  });
  const dir = path.join(root, "store");
  const folder = path.join(dir, "src/modules/auth");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "index.js"), "// Local login\n");
  const workspace = require("../gui/project")(dir, cli);
  const current = workspace.read();
  await assert.rejects(
    workspace.review(current.revision, current.design, "add-iam"),
    /IAM cannot replace.*auth/,
  );
  assert.equal(workspace.read().revision, current.revision);
});

test("Go managed documents accept server-encrypted fields and tracked sequences on supported drivers", async () => {
  const { starter, plan, field } = await import("../gui/web/design.mjs");
  const d = starter();
  const serial = {
    ...field("serial", "sequence"),
    numbering: { gapless: true, reserveUntil: "active" },
    options: { format: "T-{fiscalYear}-{number}", fiscalMonth: 7, start: 4, width: 5 },
  };
  d.modules[0].fields.push(serial);
  for (const db of ["mysql", "mongodb"]) {
    d.database = db;
    assert.match(plan(d).modules[0].fields, /serial:sequence\(gapless,reserveUntil:active\)/);
    serial.type = "encrypted";
    delete serial.options;
    delete serial.numbering;
    assert.match(plan(d).modules[0].fields, /serial:encrypted/);
    for (const database of ["oracle", "sqlserver"])
      assert.throws(() => plan({ ...d, database }), /encrypted fields/);
    Object.assign(serial, { type: "sequence", numbering: { gapless: true, reserveUntil: "active" } });
  }
  for (const db of ["oracle", "sqlserver"]) assert.throws(() => plan({ ...d, database: db }));
});
