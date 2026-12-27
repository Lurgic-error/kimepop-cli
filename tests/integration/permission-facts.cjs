// Opt in to a cross-check against private, generated SQLite services.
// The CLI runs separately with no listener address, token or application env.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { service } = require("../fixtures/workflow-service.cjs");

// Leave the fixture's HTTP idle timers running between reads. Blocking on a
// CLI for several seconds could leave a closed socket in the client's pool.
// Keep the child's argument vector out of test failures.
function explain(executable, args, options) {
  return new Promise((resolve) => {
    execFile(executable, args, options, (error, stdout, stderr) => {
      resolve({ success: !error, stdout, stderr });
    });
  });
}

const enabled = process.env.KP_PERMISSION_FACTS_LIVE === "1" && process.env.KP_OPERATIONS_LIVE === "1";
const go = process.env.KIMEPOP_GUI_TEST_GO;
for (const runtime of ["node", "go"]) {
  for (const scope of ["creator", "assigned"]) {
    test(
      runtime + " " + scope + " permission explanations agree with a fresh SQLite HTTP service",
      {
        skip: !enabled || (runtime === "go" && !go),
      },
      async (t) => {
        const { root, request, workspace } = await service(t, runtime, (m) => {
          if (scope === "creator") {
            m.statuses = [];
            m.behavior = {};
          } else if (runtime === "go") m.behavior.auditTrail = true;
          m.behavior.recordScope = scope;
        });
        const before = workspace.read().revision;
        const created = await request("maker", "POST", "", { quantity: 1, cost: "10.01" }, [
          "claim:create",
          "workflow:human",
        ]);
        assert.equal(created.code, 201);
        const { claimId: id, createdBy } = created.data;
        assert.equal(createdBy.userId, "maker");
        assert.ok(id);
        const record = JSON.stringify({ claimId: id, createdBy: { userId: createdBy.userId } });
        const exact = "claim:assigned:" + id;
        const reader = ["claim:read", "workflow:human"];
        const executable = runtime === "go" ? go : process.execPath;
        const prefix = runtime === "go" ? [] : [require.resolve("../../bin/cli.js")];
        for (const [actor, grants, expected] of [
          ["maker", reader, 200],
          ["peer", reader, 403],
          ["peer", [...reader, exact], scope === "assigned" ? 200 : 403],
          ["peer", [...reader, "claim:assigned:another"], 403],
          ["peer", ["claim:*", "workflow:human"], 403],
          ["peer", ["claim:read", exact], 403],
          ["maker", ["workflow:human"], 403],
        ]) {
          const response = await request(actor, "GET", "/" + id, undefined, grants, "human");
          assert.equal(response.code, expected, "expected record decision");
          const run = await explain(
            executable,
            [
              ...prefix,
              "permissions",
              "explain",
              "--module",
              "claim",
              "--action",
              "find",
              "--actor",
              actor,
              "--claims",
              '{"principalType":"human"}',
              "--record",
              record,
              "--grants",
              grants.join(","),
            ],
            {
              cwd: root,
              env: { PATH: process.env.PATH, HOME: path.dirname(root) },
              encoding: "utf8",
              timeout: 60000,
            },
          );
          assert.equal(run.success, true, "explanation command");
          assert.ok(!(run.stdout + run.stderr).includes(id), "outputs omit synthetic record IDs");
          assert.equal(
            run.stdout.split(" ")[0],
            response.code === 200 ? "allow" : "deny",
            "live and synthetic decisions",
          );
        }
        const current = await request("maker", "GET", "/" + id, undefined, reader);
        assert.equal(current.data.version, 1);
        assert.equal(workspace.read().revision, before);
        t.diagnostic("Seven HTTP and CLI comparisons, unchanged source revision and record version 1");
      },
    );
  }
}
