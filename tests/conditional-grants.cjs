const { test } = require("node:test");
const assert = require("node:assert/strict");
const { service, sample } = require("./fixtures/workflow-service.cjs");

function setup(module) {
  const policy = module.behavior.workflowPolicy;
  policy.rules.push({ id: "ordinary", condition: { field: "quantity", op: "lte", value: "5" } });
  Object.assign(policy.guards[1], { unlessRule: "ordinary", extraPermission: "claims:large" });
  return policy;
}
test("a conditional permission is a separate, explicit grant and cannot replace another guard", async () => {
  const { validateBehavior, reviewerGrants } = await import("../gui/web/domain.mjs");
  const {
    modules: [claim],
  } = await sample("go");
  const policy = setup(claim);
  validateBehavior(claim, "go:sqlite");
  assert.ok(reviewerGrants(policy).includes("claims:large"));
  for (const delta of [
    { extraPermission: "" },
    { unlessRule: "" },
    { unlessRule: "unknown" },
    { unlessRule: "eligible" },
    { unlessRule: "positive" },
    { extraPermission: "claims:*" },
    { extraPermission: "claims:approve" },
    { extraPermission: "role:owner" },
  ]) {
    const m = structuredClone(claim);
    Object.assign(m.behavior.workflowPolicy.guards[1], delta);
    assert.throws(() => validateBehavior(m, "go:sqlite"), JSON.stringify(delta));
  }
});
for (const runtime of ["go", "node"])
  test(
    runtime + " enforces an additional permission outside the standard range",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      timeout: 240000,
    },
    async (t) => {
      const { request, grant } = await service(t, runtime, setup);
      for (const quantity of [5, 6]) {
        const created = await request("maker", "POST", "", {
          quantity,
          cost: "12.00",
          verified: true,
          evidence: "ready",
          signedRef: "signed",
        });
        assert.equal(created.code, 201);
        const key = "/" + created.data.claimId;
        const step = (actor, status, permissions) =>
          request(actor, "PATCH", key + "/status", { status, reason: "checked" }, permissions);
        assert.equal((await step("maker", "submitted", ["claim:*"])).code, 200);
        const all = [...grant, "claims:large"];
        assert.equal((await step("maker", "approved", all)).code, 403);
        assert.equal(
          (
            await step(
              "reviewer",
              "approved",
              all.filter((p) => p !== "claims:approve"),
            )
          ).code,
          403,
        );
        if (quantity > 5) {
          assert.equal((await step("reviewer", "approved", grant)).code, 403);
          assert.equal((await step("reviewer", "approved", [...grant, "claims:*"])).code, 403);
          assert.equal((await request("maker", "GET", key)).data.status, "submitted");
        }
        assert.equal((await step("reviewer", "approved", quantity > 5 ? all : grant)).code, 200);
        const row = (await request("maker", "GET", key)).data;
        assert.equal(row.status, "approved");
        assert.equal(row.version, 3);
      }
    },
  );

for (const runtime of ["node", "go"]) {
  const go = runtime === "go";
  const previous = go ? process.env.KP_PRIOR_GO_CLI : process.env.KP_PRIOR_NODE_CLI;
  if (previous)
    test(runtime + " reviews the runtime upgrade before switching on a conditional permission", async (t) => {
      const fs = require("node:fs"),
        path = require("node:path");
      const { plan, commands } = await import("../gui/web/design.mjs");
      const design = await sample(runtime);
      const cwd = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-conditional-"));
      t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
      const root = path.join(cwd, design.name);
      const env = require("../scripts/verify-gui.cjs").testEnvironment(process.env, cwd);
      const prior = go ? [previous] : [process.execPath, previous];
      const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
      for (const [i, args] of commands(plan(design)).entries())
        require("node:child_process").execFileSync(prior[0], [...prior.slice(1), ...args], {
          cwd: i ? root : cwd,
          env,
          stdio: "pipe",
        });
      const hook = path.join(
        root,
        go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js",
      );
      fs.appendFileSync(hook, "\n// Authored claim extension.\n");
      const authored = fs.readFileSync(hook);
      const host = require("../gui/project")(root, cli);
      const current = host.read();
      const attempt = (saved) => {
        const proposal = structuredClone(saved.design);
        const policy = setup(proposal.modules[0]);
        policy.version = 2;
        policy.migrateFrom = 1;
        return host.review(saved.revision, proposal);
      };
      await assert.rejects(attempt(current), /upgrade.*conditional/i);
      assert.equal(host.read().revision, current.revision);
      const upgrade = await host.review(current.revision, current.design, "upgrade");
      await host.apply(upgrade.id);
      const reviewed = await attempt(host.read());
      await host.apply(reviewed.id);
      const saved = host.read({ recordAccess: true });
      const m = saved.design.modules[0];
      assert.equal(m.behavior.workflowPolicy.guards[1].extraPermission, "claims:large");
      assert.ok((m.reviewGrants || m.escalationGrants)?.includes("claims:large"));
      assert.deepEqual(fs.readFileSync(hook), authored);
      const latest = host.read();
      assert.equal((await host.review(latest.revision, latest.design)).files.length, 0);
    });
}
