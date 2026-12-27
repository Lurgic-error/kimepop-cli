const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { runChecks } = require("../gui/operation-runtime");
const linked = require("./workspace-links-fixture.cjs");
const marker = "private-example-binding";

function localChecks(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-service-test-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, content) => fs.writeFileSync(path.join(root, file), content);
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "integrations"));
  write("package.json", JSON.stringify({ name: "orders", jest: { roots: ["<rootDir>/src"] } }));
  write(
    "integrations/contracts.json",
    JSON.stringify({
      version: 1,
      service: "orders",
      integrations: require("./fixtures/service-links.json").integrations,
    }),
  );
  write("revision", "saved");
  write("src/routes.test.js", "test('route', () => {});");
  const read = () => ({ revision: fs.readFileSync(path.join(root, "revision"), "utf8") });
  const run = { revision: read().revision, kind: "integration" };
  return {
    root,
    write,
    run,
    check: () => runChecks({ root, env: () => process.env, read }, "integration", false, run),
  };
}

test("an unrelated passing test cannot replace a skipped service binding", async (t) => {
  const app = localChecks(t);
  const { tool, toolEnvironment } = require("../gui/operation-runtime");
  const nativeReporter = require("node:url").pathToFileURL(
    require.resolve("../gui/operation-link-reporter"),
  ).href;
  const file = "integrations/client.test.cjs";
  const title = "only this service's integrations are bound and unsigned retries are refused";
  for (const skip of [true, false]) {
    app.write(
      file,
      [
        "const test=require('node:test');",
        "test(" + JSON.stringify(title) + ", {skip:" + skip + "}, () => {});",
        "test(" + JSON.stringify(marker) + ", () => {});",
      ].join("\n"),
    );
    const result = await tool(process.execPath, ["--test", "--test-reporter", nativeReporter, file], {
      cwd: app.root,
      env: toolEnvironment(process.env),
      collect: true,
    });
    assert.ok(!result.output.includes(marker));
    const report = require("../gui/operation-tests")(app.root, false, []);
    report.nodeLinks(JSON.parse(result.output), result.code);
    report.save(app.run, true);
    assert.equal(app.run.bindingTests, skip ? "Not run" : "Passed");
    assert.equal(app.run.suites[0].status, skip ? "Incomplete" : "Passed");
    assert.deepEqual(app.run.counts, { passed: skip ? 1 : 2, failed: 0, skipped: Number(skip), todo: 0 });
  }
});

test("a skipped Go binding stays visible even when the other package tests pass", (t) => {
  const app = localChecks(t);
  app.write("go.mod", "module example.invalid/orders\n");
  const report = require("../gui/operation-tests")(app.root, true, []);
  for (const [Test, Action] of [
    ["TestIntegrationBindings", "skip"],
    ["TestOther", "pass"],
  ])
    report.line(JSON.stringify({ Package: "example.invalid/orders/integrations", Test, Action }));
  report.save(app.run, true);
  assert.equal(app.run.bindingTests, "Not run");
  assert.equal(app.run.suites[0].status, "Incomplete");
  assert.deepEqual(app.run.counts, { passed: 1, failed: 0, skipped: 1, todo: 0 });
});

test(
  "a changed source between Jest and service link tests blocks the second process",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
  },
  async (t) => {
    const app = localChecks(t);
    app.write(
      "src/routes.test.js",
      "test('route', () => { require('node:fs').writeFileSync('revision','new'); });",
    );
    app.write(
      "integrations/client.test.cjs",
      "require('node:test')('client', () => { require('node:fs').writeFileSync('ran','yes'); });",
    );
    await assert.rejects(app.check(), /source|changed/i);
    assert.equal(fs.existsSync(path.join(app.root, "ran")), false);
  },
);

test(
  "an empty or unfinished service link file never counts as a passing suite",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
  },
  async (t) => {
    const app = localChecks(t);
    for (const unfinished of [false, true]) {
      app.write(
        "integrations/client.test.cjs",
        unfinished ? "const test=require('node:test'); test.skip('first'); test.todo('second');" : "",
      );
      await assert.rejects(app.check(), /No service link test passed/);
      assert.equal(app.run.bindingTests, "Not run");
      assert.deepEqual(app.run.counts, {
        passed: 1,
        failed: 0,
        skipped: Number(unfinished),
        todo: Number(unfinished),
      });
    }
  },
);

test("workspace reviews require the named service's generated contracts and reject incomplete or mismatched copies", async (t) => {
  const app = await linked(t, "node");
  const plan = async (selection, code) => {
    const { revision, selectionScope } = await app.call("read");
    return app.call(
      "plan",
      { task: "integration", environment: "testing", selection, revision, selectionScope },
      code,
    );
  };
  const initial = await plan(["orders"], 200);
  assert.equal(initial.steps[0].checkLinks, true);
  assert.deepEqual(initial.steps[0].requires, ["invoicing"]);
  const file = app.moduleFile("orders", "contracts.json");
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(original), service: marker }));
  const invalid = await plan(["orders"], 422);
  assert.ok(!invalid.includes(marker));
  assert.equal((await plan(["invoicing"], 200)).steps[0].name, "invoicing");
  fs.writeFileSync(file, original);
  const client = app.moduleFile("orders", "client.test.cjs");
  fs.renameSync(client, client + ".saved");
  assert.match(await plan(["orders"], 422), /contract|service link/i);
  fs.renameSync(client + ".saved", client);
  assert.equal((await plan(["orders"], 200)).steps[0].checkLinks, true);
});

test(
  "a failed Node service link cannot be hidden by passing route tests in either local environment",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
    timeout: 180000,
  },
  async (t) => {
    const app = await linked(t, "node");
    const file = app.moduleFile("orders", "client.test.cjs");
    const source = fs.readFileSync(file, "utf8");
    assert.match(source, /cfg\.service, "orders"/);
    fs.writeFileSync(file, source.replace('cfg.service, "orders"', 'cfg.service, "' + marker + '"'));
    for (const [task, environment] of [
      ["integration", "testing"],
      ["tests", "development"],
    ]) {
      const receipt = await app.run(task, environment, ["orders"]);
      assert.equal(receipt.state, "Failed");
      assert.equal(receipt.environment, environment);
      assert.deepEqual(
        receipt.steps.map((s) => s.name),
        ["orders"],
      );
      const [step] = receipt.steps;
      assert.ok(step.counts.passed > 0);
      assert.equal(step.counts.failed, 1);
      assert.equal(step.suiteFailures, 1);
      assert.equal(step.bindingTests, "Failed");
      const proof = await app.call("evidence", { id: receipt.id, revision: receipt.revision, step: 0 });
      assert.equal(proof.bindingTests, "Failed");
      assert.ok(!JSON.stringify({ receipt, proof }).includes(marker));
    }
    fs.writeFileSync(file, source);
    const repaired = await app.run("integration", "testing", ["orders"]);
    assert.equal(repaired.state, "Passed");
    assert.equal(repaired.steps[0].bindingTests, "Passed");
    assert.equal(repaired.steps[0].counts.failed, 0);
  },
);

test(
  "a mixed Node sender and Go receiver report both generated binding suites without remote traffic",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GUI_TEST_GO,
    timeout: 250000,
  },
  async (t) => {
    const app = await linked(t);
    const { revision, selectionScope } = await app.call("read");
    const selection = ["orders", "invoicing"];
    for (const environment of ["staging", "production"]) {
      await app.call("plan", { task: "integration", environment, selection, revision, selectionScope }, 422);
    }
    const receipt = await app.run("integration", "testing", selection);
    assert.equal(receipt.state, "Passed");
    for (const [index, step] of receipt.steps.entries()) {
      assert.equal(step.bindingTests, "Passed");
      const proof = await app.call("evidence", { id: receipt.id, revision, step: index });
      assert.equal(proof.bindingTests, "Passed");
      assert.equal(proof.service, step.name);
      const { session } = await app.request("/service", { revision, name: step.name });
      const { run } = await app.request("/operations", { action: "lookup", id: step.receipt }, 200, session);
      const suite = run.suites.find(
        (s) => s.name === (index ? "integrations" : "integrations/client.test.cjs"),
      );
      assert.equal(suite?.passed, 1);
      assert.deepEqual(run.counts, step.counts);
      assert.equal(
        run.counts.passed,
        run.suites.reduce((n, s) => n + s.passed, 0),
      );
      assert.equal(run.counts.failed, 0);
    }
    // Run the full Go suite with a passing neighbour and a skipped binding.
    // A healthy package exit code alone must not certify this service.
    const client = app.moduleFile("invoicing", "client_test.go");
    const entry = "func TestIntegrationBindings(t *testing.T) {";
    const saved = fs.readFileSync(client, "utf8");
    assert.ok(saved.includes(entry));
    fs.writeFileSync(
      client,
      saved.replace(entry, entry + '\n t.Skip("local fixture")') +
        "\nfunc TestIntegrationOther(t *testing.T) {}\n",
    );
    const incomplete = await app.run("tests", "development", ["invoicing"]);
    assert.equal(incomplete.state, "Failed");
    assert.equal(incomplete.steps.length, 1);
    assert.equal(incomplete.steps[0].name, "invoicing");
    assert.equal(incomplete.steps[0].bindingTests, "Not run");
    assert.ok(incomplete.steps[0].counts.passed > 0);
    assert.ok(incomplete.steps[0].counts.skipped > 0);
    assert.equal(incomplete.steps[0].counts.failed, 0);
  },
);
