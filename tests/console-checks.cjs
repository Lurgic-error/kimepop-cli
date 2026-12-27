// Disposable SQLite projects. Only CLI-backed console actions and private run records are inspected.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");

function fixture(t, go, empty = false) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-checks-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "demo");
  const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
  const env = require("../scripts/verify-gui.cjs").testEnvironment(process.env, dir);
  env.KIMEPOP_GO = process.env.KIMEPOP_GO;
  env.KIMEPOP_GUI_TEST_GO = process.env.KIMEPOP_GO;
  env.GOPROXY = "off";
  const marker = "Hidden" + randomUUID().replaceAll("-", "");
  env.DATABASE_URL = marker;
  function execute(...args) {
    const result = spawnSync(cli[0], [...cli.slice(1), ...args], {
      cwd: args[0] === "new" ? dir : root,
      env,
      timeout: 60000,
    });
    assert.equal(result.status, 0, "Generate " + args[0]);
  }
  execute("new", "demo", "--db", "sqlite");
  if (!empty) execute("m", "product", "-f", "name:string!");
  const stateDir = path.join(env.KIMEPOP_GUI_HOME, createHash("sha256").update(root).digest("hex"));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const { read } = require("../gui/project")(root, cli);
  const open = () => require("../gui/operations")({ root, stateDir, read, cli, env: () => env });
  let ops = open();
  t.after(() => ops.close());
  const send = (d) => ops.handle(d);
  const payload = (task, over = {}) => ({
    action: "run",
    id: randomUUID(),
    confirmed: true,
    task,
    revision: read().revision,
    ...over,
  });
  const file = path.join(stateDir, "operations.json");
  async function finish(id) {
    for (;;) {
      const run = (await send({ action: "lookup", id })).run;
      if (run.status !== "Running") {
        assert.equal(JSON.stringify(run).includes(marker), false, "public result omitted private text");
        assert.equal(
          fs.readFileSync(file, "utf8").includes(marker),
          false,
          "private history omitted private text",
        );
        return run;
      }
      await delay(100);
    }
  }
  async function run(task) {
    const request = payload(task);
    await send(request);
    return finish(request.id);
  }
  return {
    root,
    marker,
    send,
    payload,
    finish,
    run,
    reopen: async () => {
      await ops.close();
      ops = open();
    },
  };
}
const live = process.env.KP_OPERATIONS_LIVE === "1";
test(
  "Finishing the generated hooks and documentation clears strict diagnostics in both runtimes",
  {
    skip: !live,
    timeout: 80000,
  },
  async (t) => {
    for (const go of [false, true]) {
      const { run, root } = fixture(t, go);
      const replace = (name, pattern, replacement) => {
        const file = path.join(root, name);
        const data = fs.readFileSync(file, "utf8");
        assert.match(data, pattern);
        fs.writeFileSync(file, data.replace(pattern, replacement));
      };
      if (go) {
        replace(
          "internal/modules/product/hooks.go",
          /\/\/ TODO: add record-level policy if needed\.\s*return true/,
          "return actor != nil",
        );
        replace(
          "internal/domain/product/rules.go",
          /\/\/ TODO: implement scope, ownership and separation of duties\.\s*return permitByDefault/,
          'id, _ := actor["userId"].(string)\n return id != "" && action != ""',
        );
      } else {
        const mod = "src/modules/product/";
        replace(
          mod + "entities/product.js",
          /\/\/ Add Product business rules here\./,
          'if (props.name === "retired") throw new Error("Unavailable");',
        );
        replace(mod + "policies/product.policy.js", /.*kimepop:policy-stub.*\n/, "  return actor != null;\n");
        replace(mod + "README.md", /> _Document the business problem[^\n]*/, "Tracks product availability.");
      }
      const clean = await run("doctorStrict");
      assert.equal(clean.status, "Passed", clean.message);
      assert.equal(clean.diagnostics.unfinished, 0);
    }
  },
);
test(
  "Strict diagnostics explain a new Node.js project with no modules",
  { skip: !live, timeout: 60000 },
  async (t) => {
    const { run } = fixture(t, false, true);
    const empty = await run("doctorStrict");
    assert.equal(empty.status, "Failed");
    assert.match(empty.message, /add a module/i);
  },
);
for (const go of [false, true])
  test(
    (go ? "Go" : "Node.js") + " strict diagnostics preserve quick checks and count unfinished work",
    {
      skip: !live,
      timeout: 80000,
    },
    async (t) => {
      const { send, payload, marker, root, reopen, run } = fixture(t, go);
      const file = path.join(
        root,
        go ? "internal/modules/product/hooks.go" : "src/modules/product/entities/product.js",
      );
      assert.ok(fs.existsSync(file));
      fs.appendFileSync(file, "\n// TODO " + marker + "\n");
      assert.equal((await run("doctor")).status, "Passed");
      const strict = await run("doctorStrict");
      assert.equal(strict.status, "Failed");
      assert.ok(strict.diagnostics.unfinished > 0);
      assert.match(strict.message, /unfinished/i);
      await reopen();
      assert.deepEqual((await send({ action: "lookup", id: strict.id })).run, strict);
      await assert.rejects(send(payload("doctorStrict", { confirmed: false })), /confirm/i);
      await assert.rejects(send(payload("doctorStrict", { revision: "old" })), /project changed/i);
      await assert.rejects(send(payload("doctorStrict", { action: "schedule", minutes: 15 })));
      for (const task of [
        ["doctorStrict"],
        "diagnose",
        "benchmark --custom",
        ...(!go ? ["verify", "benchmark"] : []),
      ])
        await assert.rejects(send(payload(task)), /task|Go project/i);
      assert.equal((await send({ action: "status" })).runs.length, 2);
    },
  );

// Race verification requires the native race toolchain and a warm Go module
// cache. Keep this explicit so an ordinary GUI run need not install either.
if (process.env.KP_CONSOLE_VERIFY_LIVE === "1")
  test(
    "Go verification and benchmark run generated code with private, recoverable results",
    {
      skip: !live,
      timeout: 900000,
    },
    async (t) => {
      const { run, send, payload, finish, reopen, root, marker } = fixture(t, true);
      const file = path.join(root, "performance_test.go");
      fs.writeFileSync(
        file,
        'package main\nimport ("testing";"os")\nfunc Benchmark' +
          marker +
          '(b *testing.B){if os.Getenv("DATABASE_URL")!="" {b.Fatal("unexpected environment")};for i:=0;i<b.N;i++ {}}\n',
      );
      const request = payload("benchmark");
      await send(request);
      await assert.rejects(send(payload("verify")), /active task/);
      const result = await finish(request.id);
      assert.equal(result.status, "Passed", result.message);
      const row = result.benchmarks.rows[0];
      assert.deepEqual(Object.keys(row).sort(), ["allocations", "bytes", "iterations", "ns"]);
      assert.ok(row.iterations > 0 && row.ns >= 0 && row.bytes >= 0 && row.allocations >= 0);
      await send(request);
      assert.equal((await send({ action: "status" })).runs.length, 1, "retry uses the original receipt");
      await reopen();
      assert.deepEqual((await send({ action: "lookup", id: result.id })).run, result);
      const verify = await run("verify");
      assert.equal(verify.status, "Passed", verify.message);
      assert.ok(verify.counts.passed > 0, "race tests recorded");
      assert.deepEqual(
        verify.checks.map((x) => x.status),
        Array(5).fill("Passed"),
      );
      fs.writeFileSync(
        file,
        'package main\nimport "testing"\nfunc Test' + marker + '(t *testing.T){t.Fatal("' + marker + '")}\n',
      );
      const failed = await run("verify");
      assert.equal(failed.status, "Failed");
      assert.equal(failed.counts.failed, 1);
      assert.deepEqual(
        failed.checks.map((x) => x.status),
        ["Passed", "Passed", "Passed", "Failed", "Not run"],
      );
      assert.match(failed.message, /race/i);
      const empty = await run("benchmark");
      assert.notEqual(empty.status, "Passed");
      assert.match(empty.message, /no benchmark/i);
      const stop = payload("benchmark");
      await send(stop);
      await send({
        action: "cancel",
        id: randomUUID(),
        run: stop.id,
        confirmed: true,
        revision: stop.revision,
      });
      assert.equal((await finish(stop.id)).status, "Cancelled");
    },
  );

test("Benchmark report accepts finite standard units only, caps displayed rows and hides package names and custom output", () => {
  const { benchmarkReport } = require("../gui/operation-checks");
  const report = benchmarkReport();
  for (const line of [
    "BenchmarkHidden-4 1 234 ns/op 0 B/op 0 allocs/op private",
    "BenchmarkHidden-4 0 0.3 ns/op 0 B/op 0 allocs/op",
    "BenchmarkHidden-4 1 Infinity ns/op 0 B/op 0 allocs/op",
    "BenchmarkHidden-4 1 0 ns/op -1 B/op 0 allocs/op",
    "BenchmarkHidden-4 1 1e600 ns/op 0 B/op 0 allocs/op",
  ])
    report.line(line);
  assert.equal(report.rows.length, 0);
  for (let i = 0; i < 42; i++)
    report.line("BenchmarkHidden/Private-4\t 1024 \t   0.3025 ns/op  1.32 MB/s    0 B/op  0 allocs/op");
  assert.deepEqual(report.rows[0], { iterations: 1024, ns: 0.3025, bytes: 0, allocations: 0 });
  assert.equal(report.total, 42);
  assert.equal(report.rows.length, 30);
  assert.ok(!JSON.stringify(report).includes("Private"));
});

test("Go verification fixes its argument list and reports interruption without running later steps", async (t) => {
  const { runCheck } = require("../gui/operation-checks");
  const { UserError } = require("../utils/project");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-verify-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  fs.writeFileSync(path.join(root, "go.mod"), "module example.com/private\n");
  const settings = { cwd: root, env: { GOWORK: "off" } },
    read = () => ({ design: { modules: [] } });
  const cli = ["trustedGo"];
  const calls = [];
  const run = {};
  const privateMarker = "Private" + randomUUID().replaceAll("-", "");
  const tool = async (program, args, options) => {
    calls.push([program, ...args]);
    assert.equal(options.env.GOPROXY, "off");
    assert.equal(options.env.GOTOOLCHAIN, "local");
    if (args[0] === "test") {
      options.lines(
        JSON.stringify({
          Action: "pass",
          Package: "example.com/private/" + privateMarker,
          Test: privateMarker,
        }),
      );
    }
    if (args[0] === "build") throw Error(privateMarker);
    return { code: 0 };
  };
  await assert.rejects(runCheck(tool, cli, settings, "verify", true, run, read), /^Error: Build failed/);
  assert.deepEqual(calls, [
    [...cli, "verify", "--dry-run"],
    [...cli, "doctor"],
    ["go", "mod", "verify"],
    ["go", "vet", "./..."],
    ["go", "test", "-json", "-race", "-count=1", "./..."],
    ["go", "build", "./..."],
  ]);
  assert.equal(run.counts.passed, 1);
  assert.equal(JSON.stringify(run).includes(privateMarker), false);
  const interrupted = {};
  let attempted = 0;
  await assert.rejects(
    runCheck(
      async () => {
        attempted++;
        throw new UserError("Outcome unknown. Check local processes.");
      },
      cli,
      settings,
      "verify",
      true,
      interrupted,
      read,
    ),
    /Outcome unknown/,
  );
  assert.equal(attempted, 1);
  assert.deepEqual(
    interrupted.checks.map((c) => c.status),
    ["Outcome unknown", ...Array(4).fill("Not run")],
  );
  for (const task of ["verify", "benchmark", "test --watch"])
    await assert.rejects(runCheck(tool, cli, settings, task, false, {}, read), /Go project/);
  assert.equal(calls.length, 6);
});
