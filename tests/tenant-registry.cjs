// Model an interrupted host by reverting only the private receipt, not service data.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { writeJSON, readJSON } = require("../gui/settings");
const key = () => randomBytes(36).toString("base64url");
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
for (const runtime of ["node", ...(process.env.KIMEPOP_GO ? ["go"] : [])]) {
  test(
    runtime + " interrupted deployment reconciliation verifies existing data without reapplying",
    async (t) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-tenants-"));
      const old = process.env.KIMEPOP_GUI_HOME;
      process.env.KIMEPOP_GUI_HOME = path.join(tmp, "private");
      t.after(() => {
        if (old) process.env.KIMEPOP_GUI_HOME = old;
        else delete process.env.KIMEPOP_GUI_HOME;
        fs.rmSync(tmp, { recursive: true, force: true });
      });
      const root = path.join(tmp, "shop");
      const cli =
        runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
      const command = (cwd, ...args) =>
        execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, timeout: 60000, stdio: "pipe" });
      command(tmp, "new", "shop", "--db", "sqlite");
      command(root, "m", "product", "-f", "name:string!");
      const workspace = require("../gui/project")(root, cli);
      t.after(() => workspace.console.close());
      const call = (action, params) => workspace.tenants.handle({ action, ...params });
      async function add(tenant, secret) {
        const data = { tenant, secret, purpose: "sales", revision: workspace.read().revision };
        const plan = await call("review", data);
        const result = await call("commit", { ...data, id: plan.id, confirmed: true });
        assert.equal(result.status, "complete");
        assert.ok(!JSON.stringify(result).includes(secret));
        return result;
      }
      const firstKey = key();
      const first = await add("north", firstKey);
      await assert.rejects(add("south", firstKey), /different signing key/);
      const second = await add("south", key());
      const dir = path.join(workspace.console.directory(), "deployments", second.id);
      const source = path.join(dir, "deployment.json");
      const receipt = readJSON(source);
      const file = path.join(dir, "service.db");
      const bytes = sha(file);
      writeJSON(source, { ...receipt, status: "running" });
      await assert.rejects(call("open", { id: second.id }), /Verify/);
      // Missing data cannot be silently treated as an empty or newly initialized database.
      fs.renameSync(file, file + ".hold");
      assert.equal((await call("status", { id: second.id })).status, "unconfirmed");
      assert.ok(!fs.existsSync(file));
      fs.renameSync(file + ".hold", file);
      assert.equal((await call("status", { id: second.id })).status, "complete");
      assert.equal(readJSON(source).status, "complete");
      assert.equal(sha(file), bytes);
      const child = workspace.child(await call("open", { id: second.id }));
      t.after(() => child.console.close());
      const invoke = (route, action, params) => child.console.handle(route, { action, ...params });
      const snapshot = await invoke("settings", "read");
      const revision = snapshot.revision;
      for (const [route, action, params] of [
        ["settings", "update", { values: { JWT_SECRET: firstKey } }],
        ["settings", "update", { values: { PURPOSE: "other" } }],
        ["settings", "update", { values: { JWT_AUDIENCE: first.audience } }],
        ["database", "test", { id: "" }],
        ["database", "add", { uri: "other.db", name: "other" }],
        ["database", "activate", { id: first.id }],
        ["operations", "plugin", { name: "anything" }],
        ["operations", "extension", { name: "example" }],
      ])
        await assert.rejects(invoke(route, action, { revision, confirmed: true, ...params }));
      await invoke("settings", "update", {
        revision,
        confirmed: true,
        attempt: randomUUID(),
        values: { JWT_SECRET: key() },
      });
      assert.notEqual((await invoke("settings", "read")).revision, revision);
      await assert.rejects(call("open", { id: "../" + second.id }), /Select/);
      await assert.rejects(call("open", { id: [second.id] }), /Select/);
      command(root, "m", "supplier", "-f", "name:string!");
      const base = { revision: workspace.read().revision, wholeProject: true, name: "add-supplier" };
      const sourceRequest = { ...base, fileOnly: true };
      await assert.rejects(child.migrations.revisionPlan(sourceRequest), /main project/);
      await assert.rejects(child.migrations.revisionPlan(base), /revision file/);
      await assert.rejects(
        workspace.migrations.revisionPlan({ ...sourceRequest, rollback: true }),
        /revision/,
      );
      const changes = await workspace.migrations.revisionPlan(sourceRequest);
      assert.equal(changes.kind, "source");
      assert.match(changes.file, /add-supplier[.]json$/);
      assert.ok(changes.changes.some((line) => /supplier/i.test(line)));
      const saved = await workspace.migrations.apply({ kind: "source", confirmed: true, id: changes.id });
      assert.equal(saved.status, "complete");
      await assert.rejects(workspace.migrations.apply({ kind: "source", confirmed: true, id: changes.id }));
      assert.ok(
        (await workspace.migrations.revisionPlan({ ...sourceRequest, revision: workspace.read().revision }))
          .verified,
      );
      assert.ok(!fs.existsSync(path.join(root, "app.db")));
      const tenantPlan = await child.migrations.revisionPlan({
        ...base,
        revision: workspace.read().revision,
      });
      assert.equal(tenantPlan.file, changes.file);
      assert.ok(tenantPlan.versions.some((v) => v.phase === "pending"));
      assert.equal(sha(file), bytes);
    },
  );
}

test("an unreceived tenant request can be cancelled exactly once before a late commit", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-tenant-late-"));
  const old = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(tmp, "private");
  t.after(() => {
    if (old) process.env.KIMEPOP_GUI_HOME = old;
    else delete process.env.KIMEPOP_GUI_HOME;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const cli = [process.execPath, require.resolve("../bin/cli")];
  const command = (cwd, ...args) =>
    execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, timeout: 60000, stdio: "pipe" });
  command(tmp, "new", "shop", "--db", "sqlite");
  const root = path.join(tmp, "shop");
  command(root, "m", "product", "-f", "name:string!");
  const workspace = require("../gui/project")(root, cli);
  t.after(() => workspace.console.close());
  const call = (action, params) => workspace.tenants.handle({ action, ...params });
  const input = { tenant: "north", secret: key(), purpose: "reports", revision: workspace.read().revision };
  const { id } = await call("review", input);
  assert.equal((await call("status", { id })).status, "awaiting");
  await assert.rejects(call("cancel", { id }), /Confirm/);
  assert.equal((await call("cancel", { id, confirmed: true })).status, "cancelled");
  assert.equal((await call("status", { id })).status, "cancelled");
  await assert.rejects(call("commit", { ...input, id, confirmed: true }), /Review/);
  assert.equal((await call("list")).tenants.length, 0);
  const staged = await call("review", input);
  await call("review", { ...input, tenant: "south" });
  assert.equal((await call("status", { id: staged.id })).status, "cancelled");
  await assert.rejects(call("commit", { ...input, id: staged.id, confirmed: true }), /Review/);
  assert.equal((await call("list")).tenants.length, 0);
});
