const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

async function sample(runtime) {
  const { blank, moduleSpec, field } = await import("../../gui/web/design.mjs");
  const mod = moduleSpec("claim");
  mod.statuses = ["draft", "submitted", "approved", "returned"];
  mod.fields = [
    field("quantity", "integer", true),
    { ...field("cost", "decimal", true), arg: "18,2" },
    field("evidence", "string"),
    field("signedRef", "string"),
    field("verified", "boolean"),
    field("expires", "dateOnly"),
  ];
  mod.behavior = {
    transitions: {
      draft: ["submitted"],
      submitted: ["approved", "returned"],
      approved: [],
      returned: ["draft"],
    },
    workflowPolicy: {
      version: 1,
      rules: [
        { id: "positive", onWrite: true, condition: { field: "quantity", op: "gt", value: "0" } },
        {
          id: "eligible",
          condition: {
            all: [
              { field: "cost", op: "gte", value: "10.01" },
              {
                any: [
                  { field: "verified", op: "eq", value: "true" },
                  { not: { field: "expires", op: "beforeNow" } },
                ],
              },
            ],
          },
        },
      ],
      guards: [
        { from: "draft", to: "submitted", required: ["evidence"] },
        {
          from: "submitted",
          to: "approved",
          rule: "eligible",
          permission: "claims:approve",
          role: "finance",
          independent: true,
          reason: true,
          evidence: "evidence",
          signature: "signedRef",
        },
      ],
    },
  };
  return { ...blank(), runtime, database: "sqlite", nodeDatabase: "sqlite", name: "review", modules: [mod] };
}

async function generate(t, runtime, adjust, db) {
  const { plan, commands } = await import("../../gui/web/design.mjs");
  const design = await sample(runtime);
  if (db) design.database = design.nodeDatabase = db.driver || "postgres";
  adjust?.(design.modules[0]);
  // Match the project loader's canonical folder. On macOS the OS temp
  // directory may include /var, a link to /private/var. The catalogue
  // correctly refuses to read a path with unresolved symlinks.
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-guard-")));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, design.name);
  const cli =
    runtime === "go" ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../../bin/cli")];
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(process.env, cwd);
  Object.assign(env, {
    DATABASE_URL: db ? db.uri("kp_workflow") : path.join(cwd, "review.db"),
    DB_DRIVER: design.database,
    AUTH_MODE: "jwt",
    JWT_SECRET: randomBytes(48).toString("hex"),
    NODE_ENV: "test",
    APP_ENV: "development",
    LOG_LEVEL: "silent",
    ...db?.settings,
  });
  const run = (dir, ...args) =>
    execFileSync(cli[0], [...cli.slice(1), ...args], { cwd: dir, env, stdio: "pipe" });
  for (const [i, argv] of commands(plan(design)).entries()) run(i ? root : cwd, ...argv);
  const workspace = require("../../gui/project")(root, cli);
  return { root, env, design, workspace, run: (...args) => run(root, ...args) };
}
async function service(t, runtime, adjust, db, { reviewerIssuer } = {}) {
  const { root, env, design, run, workspace } = await generate(t, runtime, adjust, db);
  const issue = reviewerIssuer && await reviewerIssuer(t, env);
  if (runtime === "go" || design.modules.some(m=>m.behavior?.storage==="relational")) {
    if (["sqlite", "postgres"].includes(design.database)) run("migrate", "create", "initial");
    run("migrate", "apply");
  } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, stdio: "pipe" });
  const stateDir = path.join(path.dirname(root), "runtime");
  fs.mkdirSync(stateDir);
  const server = require("../../gui/operation-runtime").runtime(
    { root, stateDir, env: () => env },
    () => {},
    () => {},
  );
  t.after(() => server.stop());
  await server.start(design, "test", new AbortController().signal, []);
  const request = async (userId, method, suffix = "", body, permissions = ["claim:*"], principalType) => {
    const token = issue ? issue(userId, permissions, { principalType }) :
      require("jsonwebtoken").sign({ userId, permissions, principalType }, env.JWT_SECRET, {
      expiresIn: "2m",
    });
    const res = await fetch(server.origin() + "/api/v1/claims" + suffix, {
      method,
      redirect: "error",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const response = await res.json();
    return { code: res.status, data: response.data, ...(response.meta ? { meta: response.meta } : {}) };
  };
  const grant = ["claim:*", "claims:approve", "role:finance", "workflow:human"];
  return { request, grant, root, env, server, design, run, workspace };
}

module.exports = { sample, generate, service };
