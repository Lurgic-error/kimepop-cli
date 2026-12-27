const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const { tracedProject, hidden, expected } = require("./fixtures/scenario-traces.cjs");
const run = require("../gui/scenario-runner");
function openFixture(t, root, cli) {
  const workspace = require("../gui/project")(root, cli),
    initial = fs.statSync(root);
  t.after(() => workspace.console.close());
  workspace.assertSelection = () => assert.equal(fs.statSync(root).ino, initial.ino);
  return workspace;
}
for (const runtime of ["node", "go"]) {
  const go = runtime === "go",
    skip = process.env.KP_OPERATIONS_LIVE !== "1" || (go && !process.env.KIMEPOP_GUI_TEST_GO);
  test(
    runtime + " generated tests report only the traversed rule positions and categorical outcomes",
    { skip, timeout: 380000 },
    async (t) => {
      const { root, cli, run: regenerate } = await tracedProject(t, runtime);
      const workspace = openFixture(t, root, cli);
      const check = () =>
        run(root, workspace, { module: "claim", revision: workspace.read().revision, target: "unit" });
      const output = await check();
      assert.doesNotMatch(JSON.stringify(output), hidden);
      assert.equal(output.checks.length, expected(runtime).length);
      for (const [id, result, outcome, reason, steps] of expected(runtime)) {
        const current = output.checks.find((c) => c.id === id);
        assert.equal(current?.result, result);
        assert.deepEqual(
          current.trace,
          { outcome, path: reason, steps },
          id + " must report the actual generated trace",
        );
      }
      const base = path.join(root, go ? "internal/modules/claim" : "src/modules/claim");
      const file = path.join(base, go ? "scenarios_gen_test.go" : "tests/_generated/actions.test.js");
      const body = fs.readFileSync(file, "utf8");
      const badReceipt = body.replace("kp-rule ", "kp-rule synthetic-excluded-marker ");
      assert.notEqual(badReceipt, body);
      fs.writeFileSync(file, badReceipt);
      await assert.rejects(
        check(),
        (e) => /traces/i.test(e.message) && !hidden.test(e.message),
        "Reject malformed receipts without surfacing the worker output",
      );
      const hook = path.join(base, go ? "hooks.go" : "policies/claim.policy.js");
      fs.appendFileSync(hook, "\n// Preserve the local test policy.\n");
      const preserved = fs.readFileSync(hook);
      const excluded = body.replaceAll("KIMEPOP_CAPTURE_SCENARIOS", "KIMEPOP_LEGACY_CAPTURE_DISABLED");
      assert.notEqual(excluded, body);
      fs.writeFileSync(file, excluded);
      const legacy = await check();
      assert.ok(
        legacy.checks.every((c) => !c.trace),
        "Legacy reports cannot invent traces",
      );
      assert.deepEqual(
        legacy.checks.map((c) => c.result),
        output.checks.map((c) => c.result),
      );
      fs.writeFileSync(file, body);
      const state = workspace.read();
      const m = state.design.modules.find((m) => m.name === "claim");
      const b = m.behavior;
      b.scenarios.find((s) => s.id === "wrong").expected = "deny";
      b.scenarios.find((s) => s.id === "sameOutcome").expectedPath = "unmatched";
      const preview = await workspace.review(state.revision, state.design);
      workspace.apply(preview.id);
      regenerate("generate");
      assert.ok(fs.readFileSync(hook).equals(preserved));
      const fixed = await check();
      assert.ok(fixed.checks.every((c) => c.result === "pass"));
      assert.deepEqual(
        fixed.checks.map((c) => c.trace),
        output.checks.map((c) => c.trace),
      );
      assert.doesNotMatch(JSON.stringify(fixed), hidden);
    },
  );
  test(
    runtime + " direct policy edits make a generated trace stale even when saved test cases match",
    { skip, timeout: 140000 },
    async (t) => {
      const { root, cli } = await tracedProject(t, runtime);
      const file = path.join(
        root,
        go ? "internal/modules/claim/claim.spec.json" : "src/modules/claim/claim.spec.js",
      );
      const body = fs.readFileSync(file, "utf8");
      const next = body.replace(/("op"\s*:\s*)"gt"/, '$1"gte"');
      assert.notEqual(next, body);
      fs.writeFileSync(file, next);
      const workspace = openFixture(t, root, cli);
      await assert.rejects(
        run(root, workspace, { module: "claim", revision: workspace.read().revision, target: "unit" }),
        /regenerate/i,
      );
      const changedFieldType = body.replace(/("type"\s*:\s*)"integer"/, '$1"number"');
      assert.notEqual(changedFieldType, body);
      fs.writeFileSync(file, changedFieldType);
      await assert.rejects(
        run(root, workspace, { module: "claim", revision: workspace.read().revision, target: "unit" }),
        /regenerate/i,
      );
      const restricted = body.replace(/("field"\s*:\s*)"quantity"/, '$1"privateMemo"');
      assert.notEqual(restricted, body);
      fs.writeFileSync(file, restricted);
      const current = workspace.read();
      assert.ok(current.design.modules[0].lockedViews?.includes("workflow"));
      assert.equal(current.design.modules[0].behavior?.scenarios, undefined);
      await assert.rejects(
        run(root, workspace, { module: "claim", revision: current.revision, target: "unit" }),
        (e) => !hidden.test(e.message) && /scenario/i.test(e.message),
      );
    },
  );
}
