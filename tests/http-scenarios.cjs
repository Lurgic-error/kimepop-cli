// Generated request tests must never consume operator credentials or a live connection.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { normalizeSpec, specFileBody } = require("../utils/spec");
const { options, spec, design, generate } = require("./fixtures/http-scenarios.cjs");
const { execFileSync } = require("node:child_process");
test("Node preserves reviewed HTTP scenarios and refuses invalid actors, commands and fields", () => {
  const raw = spec();
  const normalized = normalizeSpec(raw);
  assert.deepEqual(specFileBody(normalized).scenarios, raw.scenarios);
  for (const alter of [
    (s) => (s.scenarios[0].requests[0].actor = "administrator"),
    (s) => (s.scenarios[0].requests[1].command = "unknown"),
    (s) => (s.scenarios[0].requests[1].path = "https://example.invalid/"),
    (s) => (s.scenarios[0].requests[2].code = 500),
    (s) => (s.scenarios[0].requests[3].status = "foreign"),
    (s) => (s.scenarios[0].requests = []),
    (s) => (s.scenarios[0].facts.private = "unavailable"),
    (s) => (s.customActions.submit.input = { form: { type: "string" } }),
    (s) => (s.customActions.submit.method = "POST"),
    (s) => (s.customActions.submit.uses = ["another"]),
    (s) => (s.actions = ["list", "find", "changeStatus"]),
  ]) {
    const candidate = spec();
    alter(candidate);
    assert.throws(() => normalizeSpec(candidate), /scenario|command|request|public|workflow/i);
  }
  assert.throws(() => normalizeSpec(raw, { modulePath: "parent/claim" }), /scenario|command|request/i);
});

test("Go and Node plans retain command requests for SQLite and PostgreSQL only", async () => {
  const { plan } = await import("../gui/web/design.mjs");
  for (const runtime of ["go", "node"]) {
    for (const driver of ["sqlite", "postgres"]) {
      const draft = await design(runtime, driver);
      assert.deepEqual(plan(draft).modules[0].behavior.scenarios, options().scenarios);
    }
    for (const driver of ["mysql", "mongodb"]) {
      const draft = await design(runtime, driver);
      assert.throws(() => plan(draft), /HTTP.*SQLite.*PostgreSQL/);
    }
  }
});

test("Node won't edit an authored package or stale lock when enabling HTTP scenarios", async (t) => {
  const { plan, commands } = await import("../gui/web/design.mjs");
  const draft = await design("node", "postgres");
  const [create, add] = commands(plan(draft));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-request-lock-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = require("../scripts/verify-gui.cjs").testEnvironment(process.env, cwd);
  const invoke = (dir, argv) =>
    execFileSync(process.execPath, [require.resolve("../bin/cli"), ...argv], {
      cwd: dir,
      env,
      stdio: "pipe",
      timeout: 60000,
    });
  invoke(cwd, create);
  const root = path.join(cwd, draft.name),
    pkg = path.join(root, "package.json"),
    lock = path.join(root, "package-lock.json");
  const original = fs.readFileSync(pkg, "utf8");
  const reject = (pattern) => {
    const before = fs.readFileSync(pkg, "utf8");
    assert.throws(
      () => invoke(root, add),
      (err) => pattern.test(String(err.stderr)),
    );
    assert.equal(fs.readFileSync(pkg, "utf8"), before);
    assert.ok(!fs.existsSync(path.join(root, "src/modules/claim")));
  };
  fs.writeFileSync(lock, "{}");
  reject(/npm install --save-dev better-sqlite3/);
  assert.equal(fs.readFileSync(lock, "utf8"), "{}");
  fs.unlinkSync(lock);
  fs.writeFileSync(pkg, original + "\n");
  reject(/npm install --save-dev better-sqlite3/);
  for (const driver of ["mysql", "mongodb"]) {
    const content = JSON.parse(original);
    content.kimepop.database = driver;
    fs.writeFileSync(pkg, JSON.stringify(content));
    reject(/SQLite or PostgreSQL/);
  }
});

for (const runtime of ["go", "node"]) {
  const go = runtime === "go";
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || (go && !process.env.KIMEPOP_GUI_TEST_GO);
  for (const db of ["sqlite", "postgres"])
    test(
      runtime + " " + db + " generated command requests prove response, stored status, isolation and correction",
      { skip, timeout: 520000 },
      async (t) => {
        const { cwd, root, cli, invoke, run, env } = await generate(t, runtime, db);
        const sentinel = path.join(cwd, "forbidden.db");
        fs.writeFileSync(sentinel, "untouched");
        fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + sentinel + "\nOIDC_DISCOVERY=true\n");
        const actions = "src/modules/claim/tests/_generated/actions.test.js";
        const measure = () => {
          if (go)
            return invoke(root, [
              "go",
              "test",
              "-count=1",
              "-v",
              "-run",
              "^TestHTTPScenarios$",
              "./internal/modules/claim",
            ]);
          const output = invoke(
            root,
            [
              process.execPath,
              require.resolve("jest/bin/jest"),
              "--runInBand",
              "--silent",
              "--json",
              "--runTestsByPath",
              actions,
            ],
            {
              env: {
                ...env,
                AUTH_MODE: "dev",
                DATABASE_URL: sentinel,
                KIMEPOP_IAM_ORIGIN: "https://example.invalid",
                KIMEPOP_TENANT_MODE: "denied",
              },
            },
          );
          const report = JSON.parse(output);
          assert.ok(
            report.testResults[0].assertionResults.some(
              (x) => x.fullName.includes("HTTP scenarios") && x.status === "passed",
            ),
          );
          return output;
        };
        let result = measure();
        if (go) {
          assert.ok(result.includes("scenario-check request submit 401"));
          assert.ok(result.includes("scenario-check request submit 403"));
          assert.ok(result.includes("scenario-check request submit 200"));
          assert.ok(result.includes("scenario-check request approve 200"));
          assert.equal(result.match(/scenario-check stored/g)?.length, 4);
        } else {
          const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json")));
          assert.ok((db === "sqlite" ? pkg.dependencies : pkg.devDependencies)["better-sqlite3"]);
        }
        const workspace = require("../gui/project")(root, cli);
        t.after(() => workspace.console.close());
        const owned = path.join(
          root,
          go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js",
        );
        fs.appendFileSync(owned, "\n// Authored fixture.\n");
        const original = fs.readFileSync(owned);
        const change = async (alter) => {
          const state = workspace.read(),
            m = state.design.modules[0];
          alter(m.behavior.scenarios[0]);
          const review = await workspace.review(state.revision, state.design);
          workspace.apply(review.id);
          assert.ok(fs.readFileSync(owned).equals(original));
        };
        await change((s) => (s.requests[1].status = "submitted"));
        assert.throws(measure, (error) => /stored status/i.test(String(error.stdout) + String(error.stderr)));
        await change((s) => (s.requests = options().scenarios[0].requests));
        run("generate");
        measure();
        await change((s) => delete s.requests);
        if (!go) assert.ok(!fs.readFileSync(path.join(root, actions), "utf8").includes("HTTP scenarios"));
        assert.ok(fs.readFileSync(owned).equals(original));
        assert.equal(fs.readFileSync(sentinel, "utf8"), "untouched");
      },
    );
}

test(
  "Node project review preserves existing lock and guides the exact missing test dependency",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 90000 },
  async (t) => {
    const { root, cli } = await generate(t, "node", "postgres");
    const pkg = path.join(root, "package.json"),
      lock = path.join(root, "package-lock.json");
    const meta = JSON.parse(fs.readFileSync(pkg, "utf8"));
    delete meta.devDependencies["better-sqlite3"];
    const original = JSON.stringify(meta, null, 2);
    fs.writeFileSync(pkg, original);
    fs.writeFileSync(lock, "{}");
    const workspace = require("../gui/project")(root, cli);
    t.after(() => workspace.console.close());
    const { revision, design } = workspace.read();
    design.modules[0].behavior.scenarios[0].requests[1].status = "approved";
    await assert.rejects(workspace.review(revision, design), /npm install --save-dev better-sqlite3/);
    assert.equal(fs.readFileSync(pkg, "utf8"), original);
    assert.equal(fs.readFileSync(lock, "utf8"), "{}");
    assert.equal(workspace.read().revision, revision);
  },
);

test(
  "Node staged tests preserve source identity and return bounded HTTP and denial evidence only",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 180000 },
  async (t) => {
    const { root, cli } = await generate(t, "node", "sqlite");
    const workspace = require("../gui/project")(root, cli);
    t.after(() => workspace.console.close());
    const run = (data) => require("../gui/scenario-runner")(root, workspace, data);
    let selected = 0;
    workspace.assertSelection = () => selected++;
    const { revision, design } = workspace.read();
    const request = { revision, module: "claim", target: "http" };
    for (const change of [
      { revision: "outdated" },
      { url: "invalid" },
      { module: "other" },
      { target: "all-files" },
    ])
      await assert.rejects(run({ ...request, ...change }), /service|current|scenario/i);
    assert.equal(selected, 0);
    const output = await run(request);
    assert.equal(selected, 1);
    assert.equal(output.checks.length, 1);
    assert.equal(output.checks[0].result, "pass");
    assert.equal(output.checks[0].assertions, 17);
    assert.deepEqual(
      output.checks[0].calls.map((c) => c.status),
      [201, 401, 403, 200, 200],
    );
    assert.doesNotMatch(JSON.stringify(output), /facts|quantity|DATABASE_URL|JWT|\.db/);
    design.modules[0].behavior.scenarios[0].requests[0].code = 200;
    const review = await workspace.review(revision, design);
    workspace.apply(review.id);
    await assert.rejects(run(request), /current|changed/);
    const updated = { ...request, revision: workspace.read().revision };
    const failed = await run(updated);
    assert.equal(failed.checks[0].result, "fail");
    assert.deepEqual(failed.checks[0].mismatch, { command: "submit", expected: 200, observed: 401 });
    assert.equal(failed.checks[0].calls.length, 2);
    const file = path.join(root, "src/modules/claim/tests/_generated/actions.test.js");
    fs.appendFileSync(file, '\nprocess.stdout.write("private-diagnostic\\n");\n');
    const more = await run({ ...request, revision: workspace.read().revision });
    assert.doesNotMatch(JSON.stringify(more), /diagnostic|facts|JWT/);
    workspace.assertSelection = () => fs.appendFileSync(file, "\n// changed after reading\n");
    await assert.rejects(run({ ...request, revision: workspace.read().revision }), /changed/);
  },
);

test(
  "Node clean PostgreSQL install runs generated HTTP tests, keeps a valid lock and loads production without the SQLite dev driver",
  { skip: process.env.KP_HTTP_SCENARIO_INSTALL !== "1", timeout: 420000 },
  async (t) => {
    const { cwd, root, run } = await generate(t, "node", "postgres");
    const env = {
      PATH: process.env.PATH,
      HOME: cwd,
      CI: "true",
      NODE_ENV: "test",
      npm_config_cache: process.env.npm_config_cache || path.join(os.homedir(), ".npm"),
      npm_config_userconfig: path.join(cwd, ".npmrc"),
      npm_config_offline: "true",
      npm_config_fund: "false",
      npm_config_audit: "false",
      npm_config_update_notifier: "false",
    };
    const npm = (...args) => execFileSync("npm", args, { cwd: root, env, timeout: 150000, stdio: "pipe" });
    npm("install", "--package-lock-only", "--ignore-scripts");
    const lock = () => fs.readFileSync(path.join(root, "package-lock.json"));
    const before = lock();
    const packages = JSON.parse(before).packages;
    assert.ok(packages[""].devDependencies["better-sqlite3"]);
    assert.equal(packages["node_modules/better-sqlite3"].dev, true);
    npm("ci");
    const report = JSON.parse(npm("test", "--silent", "--", "--json", "--silent"));
    assert.equal(report.success, true);
    assert.equal(
      report.testResults
        .flatMap((s) => s.assertionResults)
        .filter((s) => s.fullName === "HTTP scenarios routeCase · HTTP" && s.status === "passed").length,
      1,
    );
    run("generate");
    assert.ok(before.equals(lock()));
    npm("ci", "--omit=dev");
    assert.ok(!fs.existsSync(path.join(root, "node_modules", "better-sqlite3")));
    execFileSync(process.execPath, ["-e", "require('./src/app').createApp()"], {
      cwd: root,
      env,
      timeout: 30000,
      stdio: "pipe",
    });
    assert.ok(before.equals(lock()));
  },
);

// Separate native PostgreSQL proof. The generated tests themselves always use
// disposable SQLite and never accept a database address or an operator token.
for (const runtime of ["go", "node"])
  test(
    runtime + " local route sequence and committed states agree on private PostgreSQL",
    {
      skip:
        process.env.KP_OPERATIONS_LIVE !== "1" ||
        !process.env.KP_PRIVATE_PG_BIN ||
        (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      timeout: 300000,
    },
    async (t) => {
      const database = await require("./fixtures/private-postgres.cjs")(t);
      await database.sql("CREATE DATABASE kp_workflow");
      const mod = (await design(runtime, "postgres")).modules[0];
      const { request, server, workspace } = await require("./fixtures/workflow-service.cjs").service(
        t,
        runtime,
        (m) => Object.assign(m, mod),
        database,
      );
      t.after(() => workspace.console.close());
      const entry = mod.behavior.scenarios[0];
      const created = await request("creator", "POST", "", entry.facts, ["claim:*", "workflow:human"]);
      assert.equal(created.code, 201);
      const id = created.data.claimId;
      assert.ok(id && created.data.status === "draft");
      const q =
        runtime === "go"
          ? "SELECT data->>'status' AS status FROM kp_records WHERE module='claim' AND id=$1"
          : "SELECT payload::jsonb->>'status' AS status FROM kp_documents WHERE collection='claim' AND payload::jsonb->>'claimId'=$1";
      const stored = async (state) =>
        assert.deepEqual(await database.sql(q, [id], "kp_workflow"), [{ status: state }]);
      await stored("draft");
      for (const step of entry.requests) {
        const suffix = "/" + encodeURIComponent(id) + "/" + mod.behavior.customActions[step.command].path;
        if (step.actor === "anonymous") {
          const result = await fetch(server.origin() + "/api/v1/claims" + suffix, {
            method: "PATCH",
            redirect: "error",
            headers: { "content-type": "application/json" },
            body: "{}",
            signal: AbortSignal.timeout(10000),
          });
          assert.equal(result.status, step.code);
          assert.equal((await result.json()).success, false);
        } else {
          const result = await request(
            step.actor,
            "PATCH",
            suffix,
            {},
            step.actor === "unassigned" ? ["claim:read"] : ["claim:*", "workflow:human"],
          );
          assert.equal(result.code, step.code);
          if (result.code === 200) assert.ok(result.data.claimId === id && result.data.status === step.status);
        }
        await stored(step.status);
      }
    },
  );

for (const runtime of ["node", "go"])
  test(
    runtime + " staged replay rejects tests left behind by a direct source edit",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      timeout: 260000,
    },
    async (t) => {
      const { root, cli, run } = await generate(t, runtime, "sqlite");
      const source = path.join(
        root,
        runtime === "go" ? "internal/modules/claim/claim.spec.json" : "src/modules/claim/claim.spec.js",
      );
      const workspace = require("../gui/project")(root, cli);
      t.after(() => workspace.console.close());
      workspace.assertSelection = () => {};
      const invoke = (target) =>
        require("../gui/scenario-runner")(root, workspace, {
          module: "claim",
          target,
          revision: workspace.read().revision,
        });
      const raw = fs.readFileSync(source, "utf8");
      const altered = raw.replace(/("quantity"\s*:\s*)3\b/, "$1" + "7");
      assert.notEqual(altered, raw);
      fs.writeFileSync(source, altered);
      assert.equal(workspace.read().design.modules[0].behavior.scenarios[0].facts.quantity, 7);
      await assert.rejects(invoke("http"), /regenerate|current scenarios/i);
      await assert.rejects(invoke("unit"), /regenerate|current scenarios/i);
      run("generate");
      const output = await invoke("all");
      assert.deepEqual(
        output.checks.map((c) => c.result),
        ["pass", "pass"],
      );
      assert.equal(
        output.checks.reduce((n, c) => n + c.assertions, 0),
        19,
      );
    },
  );

test(
  "Node enables HTTP scenarios through reviewed edits to an existing PostgreSQL project",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 220000 },
  async (t) => {
    const { root, cli, run } = await generate(
      t,
      "node",
      "postgres",
      (m) => delete m.behavior.scenarios[0].requests,
    );
    const packageFile = path.join(root, "package.json");
    const original = fs.readFileSync(packageFile, "utf8");
    assert.ok(!original.includes("better-sqlite3"));
    const file = path.join(root, "src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(file, "\n// Authored check.\n");
    const authored = fs.readFileSync(file);
    const workspace = require("../gui/project")(root, cli);
    t.after(() => workspace.console.close());
    workspace.assertSelection = () => {};
    const { design, revision } = workspace.read();
    design.modules[0].behavior.scenarios[0].requests = options().scenarios[0].requests;
    const review = await workspace.review(revision, design);
    assert.equal(fs.readFileSync(packageFile, "utf8"), original);
    workspace.apply(review.id);
    const after = JSON.parse(fs.readFileSync(packageFile, "utf8"));
    assert.ok(after.devDependencies["better-sqlite3"]);
    delete after.devDependencies["better-sqlite3"];
    assert.deepEqual(after, JSON.parse(original));
    run("generate");
    const saved = workspace.read();
    const output = await require("../gui/scenario-runner")(root, workspace, {
      revision: saved.revision,
      target: "all",
      module: "claim",
    });
    assert.equal(output.checks.length, 2);
    assert.ok(output.checks.every((c) => c.result === "pass"));
    assert.ok(fs.readFileSync(file).equals(authored));
  },
);
