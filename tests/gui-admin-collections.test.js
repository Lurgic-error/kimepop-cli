const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, randomBytes } = require("node:crypto");
const admin = require("../gui/admin");

function fixture(t, runtime, routes, fields = []) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-collection-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const go = runtime === "go";
  const docs = path.join(root, go ? "docs" : "src/modules/asset/docs");
  fs.mkdirSync(docs, { recursive: true });
  const header = go
    ? "\n## asset\n\nID field `assetId`. Display fields title."
    : "Every record additionally carries the framework's base fields (§7.4):\n`assetId`, `isArchived`, `archivedAt`,";
  fs.writeFileSync(path.join(docs, "API.md"), header + "\n" + routes.join("\n") + "\n");
  const design = { runtime, modules: [{ name: "asset", fields }] };
  return { root, design };
}

const list = "| GET | `/api/v1/assets` | asset:read | List |";
const create = "| POST | `/api/v1/assets` | asset:create | Create |";
const custom = "| GET | `/api/v1/assets/statistics` | asset:statistics | Summary |";

for (const runtime of ["node", "go"]) {
  test(runtime + " only record administration reads protected create-only flags", async (t) => {
    const { root } = fixture(t, runtime, [create, list]);
    const go = runtime === "go";
    fs.writeFileSync(path.join(root, go ? "kimepop.json" : "package.json"), '{"name":"inventory"}');
    fs.mkdirSync(path.join(root, ".kimepop"));
    fs.writeFileSync(path.join(root, ".kimepop/state.json"), "{}");
    const folder = path.join(root, go ? "internal" : "src", "modules/asset");
    fs.mkdirSync(folder, { recursive: true });
    const spec = {
      name: "asset",
      fields: {
        pin: { type: "secret", required: true, updatable: false },
        internalMemo: { type: "encrypted", internal: true },
        privateMemo: { type: "encrypted" },
      },
    };
    const file = path.join(folder, go ? "asset.spec.json" : "asset.spec.js");
    const source = (go ? "" : "module.exports = ") + JSON.stringify(spec);
    fs.writeFileSync(file, source);
    const workspace = require("../gui/project")(root, []);
    const previous = workspace.read();
    const handle = admin({ root, read: workspace.read, env: () => ({}), origin: () => null, stateDir: root });
    t.after(handle.close);
    const info = await handle({ action: "describe" });
    assert.deepEqual(info.modules[0].writeOnly, [
      { name: "pin", type: "secret", required: true, updatable: false },
      { name: "privateMemo", type: "encrypted", required: false },
    ]);
    assert.equal(fs.readFileSync(file, "utf8"), source);
    assert.deepEqual(workspace.read(), previous);
    assert.ok(!JSON.stringify(previous).includes("updatable"));
  });

  test(runtime + " collection-only modules keep their documented IDs and exact generated operations", (t) => {
    for (const routes of [[list], [create], [list, create], [custom, create]]) {
      const { root, design } = fixture(t, runtime, routes);
      const result = admin.catalogue(root, design, "/local/api");
      assert.equal(result.modules[0].base, "/local/api/assets");
      assert.equal(result.modules[0].idField, "assetId");
      assert.equal(result.routes.length, routes.length);
      assert.ok(result.routes.every((r) => !r.path.includes("{")));
    }
    const { root, design } = fixture(t, runtime, [custom]);
    const result = admin.catalogue(root, design, "/local/api");
    assert.ok(!result.modules[0].base, "A custom action is not a collection.");
    assert.equal(result.routes[0].path, "/local/api/assets/statistics");
  });
}

test("write-only input metadata never enters public fields, including for managed or internal fields", (t) => {
  const sentinel = randomBytes(24).toString("hex");
  const { root, design } = fixture(
    t,
    "go",
    [list, create],
    [
      { name: "title", type: "string" },
      { name: "pin", type: "secret", required: true, options: { default: sentinel, description: sentinel } },
      { name: "privateMemo", type: "encrypted", required: false, example: sentinel },
      { name: "serverMemo", type: "encrypted", internal: true },
      { name: "automatic", type: "secret", computed: true },
    ],
  );
  const info = admin.catalogue(root, design, "/api/v1");
  assert.deepEqual(
    info.modules[0].fields.map((f) => f.name),
    ["title"],
  );
  assert.ok(!JSON.stringify(info).includes(sentinel));
  assert.deepEqual(info.modules[0].writeOnly, [
    { name: "pin", type: "secret", required: true },
    { name: "privateMemo", type: "encrypted", required: false },
  ]);
  design.modules[0].domain = "iam";
  const managed = admin.catalogue(root, design, "/api/v1");
  assert.ok(!managed.modules[0].writeOnly?.length);
});

test("the admin proxy drops private response data and refuses protected query fields using saved types", async (t) => {
  const { root, design } = fixture(
    t,
    "go",
    [list, create],
    [
      { name: "title", type: "string" },
      { name: "pin", type: "secret", required: true },
      { name: "privateMemo", type: "encrypted" },
      { name: "duration", type: "secret" },
    ],
  );
  const value = randomBytes(24).toString("hex");
  const record = { title: "Widget", pin: value, privateMemo: value, duration: value };
  let calls = 0;
  const server = require("node:http").createServer((req, res) => {
    calls++;
    req.resume();
    // Simulate a service or authored hook returning too much data.
    res.end(JSON.stringify({ data: [record], ...(req.method === "POST" ? { message: value } : {}) }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const handle = admin({
    root,
    stateDir: root,
    env: () => ({}),
    read: () => ({ revision: "a", design }),
    origin: () => "http://127.0.0.1:" + server.address().port,
  });
  t.after(handle.close);
  const request = { action: "call", revision: "a", route: "GET /api/v1/assets", writeOnly: [] };
  const response = await handle(request);
  assert.ok(!JSON.stringify(response).includes(value));
  assert.ok(Number.isFinite(response.duration), "Field names cannot suppress HTTP timing.");
  assert.equal(response.body.data[0].title, "Widget");
  await assert.rejects(handle({ ...request, query: { pin: value } }), /sensitive/);
  const id = randomUUID();
  const saved = await handle({ ...request, id, confirmed: true, route: "POST /api/v1/assets", body: record });
  assert.equal(saved.state, "complete");
  assert.equal(saved.bodyWithheld, true);
  assert.ok(!JSON.stringify(saved).includes(value));
  assert.ok(!JSON.stringify(await handle({ action: "status", id })).includes(value));
  assert.ok(!fs.readFileSync(path.join(root, "console-activity.ndjson"), "utf8").includes(value));
  assert.equal(calls, 2);
});
