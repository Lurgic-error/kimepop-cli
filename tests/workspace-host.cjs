const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const setup = require("./workspace-fixture.cjs");
const json = (root, rel) => JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
const candidate = {
  operation: "service",
  name: "billing",
  runtime: "node",
  database: "sqlite",
  module: "invoice",
  port: 3166,
};

test("returning to a service retains its console only for that workspace session", async (t) => {
  const { request, read, pick, root } = await setup(t, "node");
  const { revision } = await read();
  assert.deepEqual((await read()).managed, []);
  const open = async (name, token) => (await request("/service", { revision, name }, 200, token)).session;
  const original = await open("vendors");
  assert.deepEqual((await read()).managed, [{ name: "vendors", status: "Stopped" }]);
  assert.deepEqual((await request("/project", {}, 200, await pick())).managed, []);
  assert.notEqual(await open("catalog"), original);
  assert.ok((await open("vendors")) === original, "return must keep the service process and session");
  assert.ok(
    (await open("vendors", await pick())) !== original,
    "a separate selection must not inherit the principal",
  );
  const folder = path.join(root, "services/vendors");
  fs.renameSync(folder, folder + ".saved");
  fs.cpSync(folder + ".saved", folder, { recursive: true });
  assert.deepEqual(
    (await read()).managed.find((s) => s.name === "vendors"),
    { name: "vendors", status: "Reopen" },
  );
  await request("/project", {}, 422, original);
  await request("/service", { revision, name: "vendors" }, 422);
});

test("a workspace review identifies drift even when the actual modules are already on screen", async (t) => {
  const { root, review, read } = await setup(t, "node");
  const doc = json(root, "services.json");
  doc.services[1].owns = ["legacy"];
  fs.writeFileSync(path.join(root, "services.json"), JSON.stringify(doc));
  const current = await read();
  assert.ok(current.drift);
  const plan = await review(current, { operation: "sync" });
  assert.deepEqual(plan.previous, doc.services);
  assert.deepEqual(plan.services[1].owns, ["supplier"]);
  assert.deepEqual(plan.previous[1].owns, ["legacy"]);
});

test(
  "a selected workspace authorizes specific members without giving a member sibling access",
  { timeout: 120000 },
  async (t) => {
    const { request, read, root } = await setup(t);
    const start = await read();
    assert.deepEqual(
      start.services.map((s) => [s.name, s.owns]),
      [
        ["catalog", ["product"]],
        ["vendors", ["supplier"]],
      ],
    );
    const open = (name, code, session) =>
      request("/service", { revision: start.revision, name }, code, session);
    await request("/service", { name: "catalog", revision: start.revision, path: ".." }, 422);
    for (const name of ["../catalog", "absent", "CATALOG", null, ["catalog"]]) await open(name, 422);
    const { session } = await open("vendors");
    assert.equal((await request("/project", {}, 200, session)).design.name, "vendors");
    await open("catalog", 403, session);
    await request("/admin", { action: "catalogue" }, 403);
    await request("/identity", { revision: start.revision }, 403);
    await request("/review", { revision: start.revision, task: "generate", design: {} }, 422);
    await request(
      "/review",
      { revision: start.revision, task: "workspace", design: candidate },
      422,
      session,
    );
    fs.writeFileSync(path.join(root, "services/vendors/custom.md"), "Authored changes");
    await open("vendors", 422);
    const target = path.join(root, "services/vendors");
    fs.renameSync(target, target + ".original");
    fs.symlinkSync(target + ".original", target, "dir");
    await request("/project", {}, 422);
  },
);

test(
  "new services and a standalone issuer stage one revision, protect authored files and recover a receipt",
  { timeout: 180000 },
  async (t) => {
    const { root, read, review, apply, request, pick } = await setup(t);
    const start = await read();
    for (const changes of [
      { port: 3100 },
      { port: 70000 },
      { name: "vendors" },
      { name: "../other" },
      { runtime: "shell" },
      { module: "product" },
      { module: "sessions" },
      { permissions: ["*"] },
      { name: "CATALOG" },
      { database: "other" },
    ]) {
      await review(start, { ...candidate, ...changes }, 422);
    }
    const bad = await review(start, candidate);
    assert.ok(!fs.existsSync(path.join(root, "services/billing")));
    fs.writeFileSync(path.join(root, "services/catalog/authored.md"), "Manual edit");
    await apply(bad, 422);
    assert.equal((await request("/apply/status", { id: bad.id })).state, "rejected");
    const current = await read();
    const plan = await review(current, candidate);
    assert.ok(plan.files.some((f) => f.path === "services.json" && f.action === "Update"));
    assert.ok(plan.files.some((f) => f.path === "services/billing/package.json"));
    await request("/apply", { id: plan.id }, 422, await pick());
    const saved = await apply(plan);
    assert.equal(saved.state, "saved");
    assert.equal((await apply(plan)).state, "saved");
    assert.equal((await request("/apply/status", { id: plan.id })).state, "saved");
    assert.equal(json(root, "services.json").services.length, 3);
    assert.equal(json(root, saved.backup + "/services.json").services.length, 2);
    assert.equal(json(root, "services/billing/package.json").kimepop.database, "sqlite");
    const idp = await review(saved, {
      operation: "standalone",
      runtime: "node",
      database: "sqlite",
      port: 3167,
    });
    assert.ok(idp.permissions.includes("invoice:create"));
    const result = await apply(idp);
    assert.equal(result.services.find((s) => s.identity).name, "identity");
    assert.deepEqual(result.services.find((s) => s.identity).owns, []);
    assert.ok(json(root, "services/identity/.kimepop/consumer-permissions.json").includes("product:read"));
    await review(result, { operation: "embedded", name: "catalog" }, 422);
    assert.equal(fs.readFileSync(path.join(root, "services/catalog/authored.md"), "utf8"), "Manual edit");
    const next = await review(result, {
      ...candidate,
      name: "stock",
      runtime: "go",
      module: "stockitem",
      port: 3168,
    });
    assert.ok(next.permissions.includes("stockitem:read"));
    await apply(next);
    assert.ok(json(root, "services/identity/.kimepop/consumer-permissions.json").includes("stockitem:read"));
    assert.equal((await request("/apply/status", { id: plan.id })).state, "newer");
  },
);

for (const runtime of ["node", "go"])
  test(
    "an existing " + runtime + " application can own embedded IAM for its workspace",
    { timeout: 180000 },
    async (t) => {
      const { root, read, review, apply, request } = await setup(t, runtime);
      const start = await read();
      const first = await review(start, { operation: "embedded", name: "catalog" });
      await request("/apply/cancel", { id: first.id });
      await apply(first, 422);
      const plan = await review(start, { operation: "embedded", name: "catalog" });
      assert.ok(plan.permissions.includes("supplier:read"));
      assert.ok(!plan.permissions.includes("product:read"));
      const saved = await apply(plan);
      assert.equal(saved.services[0].identity, true);
      assert.equal(json(root, "services.json").services[0].identity, true);
      assert.ok(json(root, "services/catalog/.kimepop/consumer-permissions.json").includes("supplier:read"));
      const again = await review(saved, { operation: "sync" });
      assert.deepEqual(again.files, []);
      await review(saved, { operation: "standalone", runtime: "go", database: "sqlite", port: 3167 }, 422);
      const meta = json(root, "services.json");
      meta.services[1].owns = ["old"];
      fs.writeFileSync(path.join(root, "services.json"), JSON.stringify(meta));
      const changed = await read();
      assert.equal(changed.drift, true);
      const fix = await review(changed, { operation: "sync" });
      assert.deepEqual(fix.files, [{ path: "services.json", action: "Update" }]);
      await apply(fix);
      assert.deepEqual(json(root, "services.json").services[1].owns, ["supplier"]);
    },
  );
