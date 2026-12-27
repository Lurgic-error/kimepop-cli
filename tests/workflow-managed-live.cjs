// Exercise the CLI on real generated services, then inspect the same declarations
// in the project editor and use the resulting HTTP API. All data is synthetic.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { service } = require("./fixtures/workflow-service.cjs");

function audits(runtime, env, id) {
  const db = new DatabaseSync(env.DATABASE_URL, { readOnly: true });
  try {
    const query =
      runtime === "go"
        ? "SELECT COUNT(*) AS n FROM kp_audit WHERE id=?"
        : "SELECT COUNT(*) AS n FROM kp_documents WHERE collection='auditLog' AND json_extract(payload,'$.entityId')=?";
    return db.prepare(query).get(id).n;
  } finally {
    db.close();
  }
}
async function inspect(t, runtime, root) {
  const host = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
  t.after(() => host.close());
  const origin = "http://127.0.0.1:" + host.address().port;
  const browser = await require("./browser/fixture-engine.cjs").browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const errors = [],
    writes = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    if (["/apply", "/review", "/generate"].includes(new URL(r.url()).pathname)) writes.push(r.method());
  });
  page.setDefaultTimeout(20000);
  const open = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
  assert.equal(open.status(), 200);
  const { session } = await open.json();
  await page.goto(origin + "/?view=workflow&module=claim#project=" + session);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = page.locator("dialog[open]").last();
  const guard = button("Edit guard from draft to submitted");
  await guard.waitFor();
  for (const [width, dark, forced] of [
    [1440, false, false],
    [768, true, false],
    [768, false, true],
    [320, true, false],
  ]) {
    await page.setViewportSize({ width, height: width === 320 ? 700 : 920 });
    await page.emulateMedia({
      colorScheme: dark ? "dark" : "light",
      forcedColors: forced ? "active" : "none",
    });
    await page.evaluate(
      (scale) => {
        document.documentElement.style.fontSize = scale;
      },
      width === 320 ? "200%" : "100%",
    );
    if (width === 768) await guard.click();
    else await guard.press("Enter");
    await dialog.waitFor();
    const permission = dialog.getByLabel("Required permission", { exact: true });
    assert.equal(await permission.inputValue(), "claims:submit");
    await permission.focus();
    assert.ok(
      await dialog.evaluate((el) =>
        [el, el.querySelector(".body"), document.documentElement].every(
          (n) => !n || n.scrollWidth <= n.clientWidth + 1,
        ),
      ),
      "dialog at " + width,
    );
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(
          process.env.KP_EVIDENCE,
          runtime + "-managed-" + width + (forced ? "-forced" : "") + ".png",
        ),
      });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await guard.evaluate((el) => document.activeElement === el), "focus returns to the guard");
    if (width === 1440) await page.reload();
  }
  await button("Policy v2").press("Enter");
  await dialog.waitFor();
  assert.equal(await dialog.getByLabel("Migrate from version").inputValue(), "1");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  t.diagnostic(runtime + " editor showed the saved grant and migration setting with no source write");
}

for (const runtime of ["node", "go"]) {
  test(
    runtime + " managed CLI preserves authored hooks, migrates only reviewed records and enforces new guards",
    {
      timeout: 480000,
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
    },
    async (t) => {
      const api = await service(t, runtime, (m) => m.behavior.transitions.draft.push("returned"));
      const { root, env, server, request, workspace } = api;
      const hook = path.join(
        root,
        runtime === "go" ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js",
      );
      const run = (...args) => {
        try {
          return api.run(...args).toString();
        } catch (error) {
          throw Error(runtime + " " + args.slice(0, 2).join(" ") + " failed with exit " + error.status);
        }
      };
      const sample = { quantity: 1, cost: "12.00", evidence: "A", signedRef: "B", verified: true };
      const created = await request("maker", "POST", "", sample);
      assert.equal(created.code, 201);
      const id = created.data.claimId;
      const read = async () => {
        const r = await request("reader", "GET", "/" + id);
        assert.equal(r.code, 200);
        return r.data;
      };
      const before = await read();
      assert.equal(before.metadata.workflow.version, 1);
      await server.stop();
      fs.appendFileSync(hook, "\n// Local workflow extension\n");
      const authored = fs.readFileSync(hook);
      const state = workspace.read();
      const doc = JSON.parse(run("workflow", "show", "claim", "--managed"));
      assert.deepEqual(doc.workflowPolicy, state.design.modules[0].behavior.workflowPolicy);
      const graph = path.join(path.dirname(root), "proposal.json");
      const policy = doc.workflowPolicy;
      doc.transitions.draft = ["submitted"];
      Object.assign(policy, {
        version: 2,
        migrateFrom: 1,
        finalStatuses: ["approved"],
        calendar: { weekdays: [1, 2, 3, 4, 5] },
      });
      Object.assign(policy.guards[0], { permission: "claims:submit", reason: true });
      policy.guards.push({
        from: "submitted",
        to: "returned",
        independent: true,
        permission: "claims:return",
        reason: true,
      });
      fs.writeFileSync(graph, JSON.stringify(doc));
      const args = ["workflow", "set", "claim", graph, "--managed"];
      const plan = JSON.parse(run(...args, "--dry-run"));
      assert.equal(workspace.read().revision, state.revision);
      const result = JSON.parse(run(...args, "--approve", plan.approval));
      assert.equal(result.status, "updated");
      assert.equal(audits(runtime, env, id), 1);
      t.diagnostic(runtime + " source reviewed and saved. No record changed.");
      run("generate", "claim");
      run("upgrade", "--allow-dirty");
      assert.ok(fs.readFileSync(hook).equals(authored), "authored hooks survived generation and upgrade");
      const saved = workspace.read();
      assert.deepEqual(saved.design.modules[0].behavior.workflowPolicy, policy);
      assert.deepEqual(saved.design.modules[0].behavior.transitions, doc.transitions);
      if (process.env.KP_COMPARE_CLI === "1") await inspect(t, runtime, root);
      assert.equal(workspace.read().revision, saved.revision);
      await server.start(saved.design, "updated", new AbortController().signal, []);
      const original = await read();
      assert.equal(original.version, before.version);
      assert.equal(original.metadata.workflow.version, 1);
      const move = async (user, status, permissions, reason = "Manual review") =>
        (await request(user, "PATCH", "/" + id + "/status", { status, reason }, permissions)).code;
      const submit = ["claim:*", "claims:submit"];
      const migrate = ["claim:*", "workflow:migrate", "workflow:human"];
      assert.equal(await move("maker", "submitted", submit), 409);
      assert.equal(await move("maker", "draft", migrate), 403);
      assert.equal(await move("migrator", "draft", ["claim:*", "workflow:human"]), 403);
      assert.equal(audits(runtime, env, id), 1);
      assert.equal(await move("migrator", "draft", migrate), 200);
      const migrated = await read();
      assert.equal(migrated.metadata.workflow.version, 2);
      assert.equal(migrated.metadata.workflow.migratedFrom, 1);
      assert.equal(await move("maker", "submitted", ["claim:*"]), 403);
      assert.equal(await move("maker", "returned", submit), 422);
      assert.equal(audits(runtime, env, id), 2);
      assert.equal(await move("maker", "submitted", submit), 200);
      assert.equal(await move("maker", "returned", ["claim:*", "claims:return", "workflow:human"]), 403);
      assert.equal(await move("reviewer", "returned", ["claim:*", "claims:return", "workflow:human"]), 200);
      assert.equal((await read()).status, "returned");
      assert.equal(audits(runtime, env, id), 4);
      const fresh = await request("new-maker", "POST", "", sample);
      assert.equal(fresh.code, 201);
      const freshRead = await request("reader", "GET", "/" + fresh.data.claimId);
      assert.equal(freshRead.data.metadata.workflow.version, 2);
      t.diagnostic(
        runtime +
          " verified stale-version rejection, independent migration, two guarded updates and four total audit events",
      );
    },
  );
}
