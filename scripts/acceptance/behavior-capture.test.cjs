const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const driver = path.join(__dirname, "behavior-capture.cjs");
const title = "save (item) + [draft]?";
const marker = "synthetic-output-must-stay-private";
const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-capture-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ["gui", "tests"]) fs.mkdirSync(path.join(root, dir));
  const source = path.join(root, "gui/item.cjs");
  const file = path.join(root, "tests/item.cjs");
  const out = path.join(root, "proof");
  fs.writeFileSync(source, "module.exports = false;");
  const write = (body) =>
    fs.writeFileSync(
      file,
      `const test = require("node:test"), assert = require("node:assert/strict");
const name = ${JSON.stringify(title)}, secret = ${JSON.stringify(marker)};
${body}\n`,
    );
  function run(input = "gui/item.cjs", selected = title) {
    const result = spawnSync(process.execPath, [driver, out, "tests/item.cjs", selected, input], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, KP_CAPTURE_CANARY: marker },
    });
    assert.equal(result.error, undefined);
    assert.ok(!(result.stdout + result.stderr).includes(marker));
    return result;
  }
  function attempt(code, expected) {
    const { status, stdout } = run();
    assert.equal(status, code);
    const { receipt } = JSON.parse(stdout);
    assert.match(receipt, /^[a-f0-9-]{36}\.json$/);
    const location = path.join(out, receipt);
    const raw = fs.readFileSync(location, "utf8");
    assert.ok(!raw.includes(marker) && !raw.includes(root));
    const value = JSON.parse(raw);
    assert.equal(value.outcome, expected);
    assert.equal(value.title, title);
    assert.equal(value.suite, "tests/item.cjs");
    return { value, location };
  }
  return { source, file, out, write, attempt, run };
}

test("an assertion and later pass retain two private observations for the exact same test", (t) => {
  const { source, file, out, write, attempt } = fixture(t);
  write(`test(name, () => {
    console.log(secret);
    console.error(secret);
    assert.equal(process.env.KP_CAPTURE_CANARY, undefined);
    assert.equal(require("../gui/item.cjs"), true, secret);
  });
  test(name + " extra", () => assert.fail(secret));`);
  const first = attempt(1, "assertion");
  assert.equal(first.value.workerExit, 1);
  assert.equal(first.value.line, 3);
  assert.equal(first.value.inputs["gui/item.cjs"], digest(source));
  assert.equal(first.value.inputs["tests/item.cjs"], digest(file));
  const original = digest(first.location);
  fs.writeFileSync(source, "module.exports = true;");
  const next = attempt(0, "passed");
  assert.equal(next.value.workerExit, 0);
  assert.equal(next.value.inputs["gui/item.cjs"], digest(source));
  assert.equal(next.value.inputs["tests/item.cjs"], first.value.inputs["tests/item.cjs"]);
  assert.notEqual(first.location, next.location);
  assert.equal(digest(first.location), original);
  assert.equal(fs.readdirSync(out).length, 2);
  if (process.getuid) {
    assert.equal(fs.statSync(out).mode & 0o777, 0o700);
    for (const f of [first.location, next.location]) assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  }
});

test("receipt comparison requires an earlier assertion, the unchanged test and changed inputs", (t) => {
  const { source, out, write, attempt } = fixture(t);
  write('test(name, () => assert.equal(require("../gui/item.cjs"), true, secret));');
  const first = attempt(1, "assertion");
  fs.writeFileSync(source, "module.exports = true;");
  const next = attempt(0, "passed");
  const file = (item) => path.basename(item.location);
  assert.ok(first.value.started <= first.value.finished && first.value.finished <= next.value.started);
  function compare(earlier, later, expected) {
    const result = spawnSync(process.execPath, [driver, "--compare", out, earlier, later], {
      encoding: "utf8",
    });
    assert.equal(result.status, expected);
    for (const sensitive of [title, marker, out, "gui/item.cjs"])
      assert.ok(!(result.stderr + result.stdout).includes(sensitive));
    return result.stdout;
  }
  const result = JSON.parse(compare(file(first), file(next), 0));
  assert.deepEqual(result, {
    outcome: "review",
    changedInputs: 1,
    earlier: digest(first.location),
    later: digest(next.location),
  });
  compare(file(next), file(first), 2);
  compare(file(first), file(first), 2);
  compare("../" + file(first), file(next), 2);
  const other = "abcabcab-1234-4123-aeee-123456789abc.json";
  const replacement = path.join(out, other);
  for (const changed of [
    { outcome: "setup" },
    { workerExit: 0 },
    { started: next.value.started },
    { finished: next.value.finished },
    { finished: "invalid" },
    { suite: "tests/other.cjs" },
    { title: marker },
    { line: 42 },
    { node: "v0.0.0" },
    { inputs: next.value.inputs },
    { inputs: { ...first.value.inputs, "tests/item.cjs": "0".repeat(64) } },
    { inputs: { ...first.value.inputs, "extra.js": "0".repeat(64) } },
    { inputs: { ...first.value.inputs, "gui/item.cjs": "bad hash" } },
  ]) {
    fs.writeFileSync(replacement, JSON.stringify({ ...first.value, ...changed }), { mode: 0o600 });
    compare(other, file(next), 2);
  }
  fs.unlinkSync(replacement);
  fs.symlinkSync(first.location, replacement);
  compare(other, file(next), 2);
});

test("incomplete attempts, hook assertions and ambiguous names never become behavioral results", (t) => {
  const { write, attempt } = fixture(t);
  for (const [expected, body] of [
    ["skipped", "test.skip(name, () => {});"],
    ["todo", "test.todo(name);"],
    ["setup", "test.before(() => assert.fail(secret)); test(name, () => {});"],
    ["setup", "test.after(() => assert.fail(secret)); test(name, () => {});"],
    ["setup", "throw Error(secret);"],
    ["timeout", "test(name, {timeout: 10}, () => new Promise(r => setTimeout(r, 50)));"],
    [
      "cancelled",
      "const ac = new AbortController(); test(name, {signal: ac.signal}, async () => { ac.abort(); await new Promise(r => setImmediate(r)); });",
    ],
    ["error", "test(name, () => { throw Error(secret); });"],
    ["duplicate", "test(name, () => {}); test(name, () => {});"],
    ["missing", "test(name + secret, () => assert.fail(secret));"],
    ["changed", 'test(name, () => require("node:fs").appendFileSync("gui/item.cjs", " "));'],
  ]) {
    write(body);
    attempt(2, expected);
  }
});

test("the runner's file-level success for zero matching tests is not a test result", (t) => {
  const { run, write } = fixture(t);
  write('test("another title", () => {});');
  const selected = run("gui/item.cjs", "tests/item.cjs");
  assert.equal(selected.status, 2);
  assert.equal(JSON.parse(selected.stdout).outcome, "missing");
});

test("a public folder, symlink or escaping source blocks the attempt before running the test", (t) => {
  const { source, out, write, run } = fixture(t);
  write('test(name, () => require("node:fs").appendFileSync("gui/item.cjs", " "));');
  const before = digest(source);
  fs.mkdirSync(out, { mode: 0o700 });
  if (process.getuid) {
    fs.chmodSync(out, 0o755);
    assert.equal(run().status, 2);
    fs.chmodSync(out, 0o700);
    fs.symlinkSync(source, path.join(path.dirname(source), "alias.cjs"));
    assert.equal(run("gui/alias.cjs").status, 2);
  }
  assert.equal(run("../other.cjs").status, 2);
  assert.equal(digest(source), before);
  assert.deepEqual(fs.readdirSync(out), []);
});

test(
  "the evidence directory must still be private after the test completes",
  { skip: !process.getuid },
  (t) => {
    const { out, write, run } = fixture(t);
    write('test(name, () => require("node:fs").chmodSync("proof", 0o755));');
    assert.equal(run().status, 2);
    assert.deepEqual(fs.readdirSync(out), []);
  },
);
