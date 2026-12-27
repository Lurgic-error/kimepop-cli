const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");
const { sample } = require("./workflow-service.cjs");
function options() {
  return {
    initialStatus: "draft",
    transitions: { draft: ["submitted"], submitted: ["approved"], approved: [] },
    customActions: {
      submit: {
        method: "PATCH",
        path: "submit-now",
        from: ["draft"],
        to: ["submitted"],
        permission: "claim:submit",
        event: "CLAIM_SUBMITTED",
      },
      approve: {
        method: "PATCH",
        path: "approve",
        from: ["submitted"],
        to: ["approved"],
        permission: "claim:approve",
        event: "CLAIM_APPROVED",
      },
    },
    workflowPolicy: {
      version: 1,
      rules: [{ id: "positive", condition: { field: "quantity", op: "gt", value: "0" } }],
    },
    scenarios: [
      {
        id: "routeCase",
        rule: "positive",
        at: "2026-12-15T00:00:00Z",
        facts: { quantity: 3 },
        expected: "allow",
        expectedPath: "condition:true",
        requests: [
          { actor: "anonymous", command: "submit", code: 401, status: "draft" },
          { actor: "unassigned", command: "submit", code: 403, status: "draft" },
          { actor: "creator", command: "submit", code: 200, status: "submitted" },
          { actor: "reviewer", command: "approve", code: 200, status: "approved" },
        ],
      },
    ],
  };
}
function spec() {
  return {
    name: "claim",
    fields: { quantity: { type: "integer", required: true } },
    statuses: ["draft", "submitted", "approved"],
    ...options(),
  };
}
async function design(runtime, db = "sqlite") {
  const draft = await sample(runtime),
    m = draft.modules[0];
  draft.database = draft.nodeDatabase = db;
  m.statuses = spec().statuses;
  m.fields = m.fields.slice(0, 1);
  m.behavior = options();
  return draft;
}

async function generate(t, runtime, db, configure) {
  const { plan, commands } = await import("../../gui/web/design.mjs");
  const d = await design(runtime, db);
  configure?.(d.modules[0]);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-route-case-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, d.name);
  const cli =
    runtime === "go" ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../../bin/cli")];
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(process.env, cwd);
  const invoke = (folder, argv, extra = {}) =>
    execFileSync(argv[0], argv.slice(1), {
      cwd: folder,
      env,
      stdio: "pipe",
      encoding: "utf8",
      timeout: 180000,
      ...extra,
    });
  const run = (...args) => invoke(root, [...cli, ...args]);
  for (const [index, argv] of commands(plan(d)).entries()) invoke(index ? root : cwd, [...cli, ...argv]);
  return { cwd, root, cli, invoke, run, env };
}

module.exports = { options, spec, design, generate };
