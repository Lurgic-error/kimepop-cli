const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const project = require("../gui/project");

test("open generated IAM, protect managed specs, and refuse unrecognised dynamic source", async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "kp-iam-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "example");
  const cli = [process.execPath, require.resolve("../bin/cli")];
  const run = (cwd, ...args) => execFileSync(cli[0], [cli[1], ...args], { cwd, stdio: "pipe" });
  run(parent, "new", "example", "--db", "mongodb");
  run(root, "m", "product", "-f", "name:string!");
  const workspace = project(root, cli);
  const before = workspace.read();
  const review = await workspace.review(before.revision, before.design, "add-iam");
  const result = workspace.apply(review.id);
  assert.ok(result.design.modules.some((m) => m.name === "users"));
  const describe = require("../gui/admin")({
    root,
    cli,
    read: workspace.read,
    env: () => ({}),
    origin: () => null,
    stateDir: parent,
  });
  const info = await describe({ action: "describe" });
  assert.equal(info.iam, true);
  assert.ok(info.grants.includes("product:read"));
  assert.ok(info.routes.find((r) => r.path === "/api/v1/users/{userId}"));
  assert.equal(JSON.stringify(info).includes("passwordHash"), false);
  const next = structuredClone(result.design);
  next.modules = next.modules.filter((m) => m.name !== "roles");
  await assert.rejects(workspace.review(result.revision, next), /IAM/);
  await assert.rejects(describe({ action: "call", route: "POST /auth/login" }));
  await assert.rejects(describe({ action: "seed", confirmed: false }));
  fs.appendFileSync(
    path.join(root, "src/modules/roles/role.spec.js"),
    "\nthrow new Error('never execute')\n",
  );
  assert.throws(() => workspace.read(), /static Node/);
});

test("local API routes reject unlisted and malformed targets", async (t) => {
  const { catalogue, buildPath, redact } = require("../gui/admin");
  const route = { path: "/api/v1/items/{itemId}" };
  assert.equal(buildPath(route, { itemId: "item-2" }, { page: "1" }), "/api/v1/items/item-2?page=1");
  for (const id of ["..", "/", "a/b", "%2f", "name?", "a#b", ["item-2"], null, ""])
    assert.throws(() => buildPath(route, { itemId: id }));
  assert.throws(() => buildPath(route, { itemId: "one", other: "two" }));
  assert.throws(() => buildPath(route, { itemId: "one" }, { token: "secret" }));
  assert.deepEqual(redact({ accessToken: "a", passwordHash: "b", rows: [{ email: "e", secret: "c" }] }), {
    rows: [{ email: "e" }],
  });
});
for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"])
  test(runtime + " IAM permissions include explicit consumer grants", (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "iam-registry-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const root = path.join(cwd, "accounts");
    const go = runtime === "go";
    const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
    const run = (dir, ...args) =>
      execFileSync(cli[0], [...cli.slice(1), ...args], { cwd: dir, stdio: "pipe" });
    run(cwd, "new", "accounts", "--db", go ? "sqlite" : "mongodb");
    run(root, "add-iam");
    const file = path.join(root, ".kimepop/consumer-permissions.json");
    fs.writeFileSync(file, JSON.stringify(["invoice:read", "invoice:create"]));
    run(root, "generate");
    const registry = path.join(
      root,
      go ? "internal/modules/roles/permissions.json" : "src/modules/roles/_generated/permissions.registry.js",
    );
    assert.ok(fs.readFileSync(registry, "utf8").includes("invoice:read"));
    run(root, "doctor");
    for (const bad of ["invoice:*", "user:update", "constructor:read", "x:read,delete"]) {
      fs.writeFileSync(file, JSON.stringify([bad]));
      assert.throws(() => run(root, "generate"));
    }
  });

test("write receipts survive lost responses, refuse replay and detect journal changes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-journal-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "docs"));
  fs.writeFileSync(
    path.join(root, "docs/API.md"),
    "\n## widget\n| POST | `/api/v1/widgets` | widget:create | Create |\n",
  );
  let writes = 0;
  const server = require("node:http").createServer((req, res) => {
    writes++;
    req.socket.destroy();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const opts = {
    root,
    read: () => ({ revision: "a", design: { runtime: "go", modules: [{ name: "widget", fields: [] }] } }),
    origin: () => "http://127.0.0.1:" + server.address().port,
    env: () => ({}),
    stateDir: root,
  };
  const admin = require("../gui/admin")(opts);
  const id = require("node:crypto").randomUUID();
  const req = {
    action: "call",
    id,
    confirmed: true,
    route: "POST /api/v1/widgets",
    revision: "a",
    body: { name: "sensitive-value" },
  };
  assert.equal((await admin(req)).state, "unknown");
  admin.close();
  const reopened = require("../gui/admin")(opts);
  t.after(reopened.close);
  assert.equal((await reopened({ action: "status", id })).state, "unknown");
  await assert.rejects(reopened(req), /already submitted/);
  assert.equal(writes, 1);
  const file = path.join(root, "console-activity.ndjson");
  const log = fs.readFileSync(file, "utf8");
  assert.ok(!log.includes(req.body.name));
  fs.writeFileSync(file, log.replace("unknown", "complete"));
  await assert.rejects(reopened({ action: "activity" }), /verification failed/);
});
