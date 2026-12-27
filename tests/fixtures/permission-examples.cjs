const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");

const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const node = require.resolve("../../bin/cli.js");

// No credentials, database or server process. Only the independent reference
// CLI below uses command arguments, all of them fixed synthetic test facts.
function example(t, runtime, complete = false) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-access-example-")));
  const root = path.join(dir, "trial");
  const before = process.env;
  const env = testEnvironment(before, dir);
  process.env = { ...env, KIMEPOP_GO: go, API_PREFIX: "/local-api" };
  const cleanup = [];
  t.after(async () => {
    try {
      for (const close of cleanup.reverse()) await close();
    } finally {
      process.env = before;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  const cli = runtime === "go" ? [go] : [process.execPath, node];
  const run = (...args) => {
    const result = spawnSync(cli[0], [...cli.slice(1), ...args], {
      cwd: args[0] === "new" ? dir : root,
      encoding: "utf8",
      timeout: 60000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, args[0] + " failed in synthetic " + runtime + " example");
    return result.stdout.trim();
  };
  run("new", "trial", "--db", "sqlite");
  const add = (module, options, ...args) =>
    run("m", module, "-f", "title:string!", ...args, "--module-options", JSON.stringify(options));
  add(
    "claim",
    {
      recordScope: "assigned",
      ...(runtime === "go" ? { auditTrail: true } : {}),
      transitions: { draft: ["submitted"], submitted: [] },
      workflowPolicy: {
        version: 1,
        guards: [{ from: "draft", to: "submitted", permission: "claims:submit" }],
      },
    },
    "--statuses",
    "draft,submitted",
  );
  if (complete) {
    add("note", { recordScope: "creator" }, ...(runtime === "go" ? ["--files", "--export", "title"] : []));
    add("product", {
      actions: ["list", "find"],
      permissions: { read: "inventory:read" },
      customActions: {
        byTitle: {
          from: [],
          to: [],
          builtin: "records",
          target: "query",
          method: "GET",
          path: "by-title",
          permission: "stock:query",
          projection: { filters: { needle: "title" }, columns: { label: "title" }, limit: 5 },
        },
      },
    });
    if (runtime === "go")
      add("registerEntry", { recordScope: "register", actions: ["find", "list", "create"] });
  }
  const spec = (module) =>
    path.join(
      root,
      runtime === "go" ? "internal/modules" : "src/modules",
      module,
      module + (runtime === "go" ? ".spec.json" : ".spec.js"),
    );
  return { dir, root, cli, spec, run, env, cleanup };
}
module.exports = { example, go };
