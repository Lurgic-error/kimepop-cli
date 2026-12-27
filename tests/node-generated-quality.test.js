const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { normalizeSpec } = require("../utils/spec");
const { withPaths } = require("../utils/modulePaths");
const { generateValidatorTest, generateRoutesTest } = require("../generators/tests");

const cli = require.resolve("../bin/cli");
const modules = path.resolve(__dirname, "../node_modules");
const read = (file) => fs.readFileSync(file, "utf8");

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-quality-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "demo");
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: args[0] === "new" ? dir : root,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
  }
  run("new", "demo", "--db", "mongodb");
  return { root, run };
}

// The CLI package doesn't install Jest. Run the emitted synchronous scenarios
// with Node assertions and the project's real entity, field rules and core.
function execute(root, file, shouldPass = true) {
  const result = spawnSync(process.execPath, ["-e", `
    const assert = require("node:assert/strict");
    let completed = 0;
    global.describe = (label, fn) => fn();
    global.it = (label, fn) => { fn(); completed++; };
    global.expect = (value) => ({
      toEqual: expected => assert.deepEqual(value, expected),
      toBe: expected => assert.equal(value, expected),
      toThrow: pattern => assert.throws(value, pattern),
    });
    require(process.argv[1]);
    assert.ok(completed > 0);
  `, file], { cwd: root, env: { NODE_ENV: "test", NODE_PATH: modules }, encoding: "utf8" });
  if (shouldPass) assert.equal(result.status, 0, result.stderr);
  else {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /AssertionError/);
  }
}

test("new Node module and child tests enforce lifecycle behavior and survive required field changes", (t) => {
  const { root, run } = setup(t);
  run("m", "claim", "-f", "name:string!,privateNote:encrypted", "--statuses", "draft,active,archived");
  run("add-sub-module", "claim", "equipment", "-f", "serial:string!");
  const dir = path.join(root, "src/modules/claim");
  const file = path.join(dir, "tests/claim.test.js");
  const child = path.join(dir, "equipment/tests/equipment.test.js");
  for (const suite of [file, child]) {
    assert.doesNotMatch(read(suite), /(?:it|test)\.(?:todo|skip)\(/);
    execute(root, suite);
  }
  const original = read(file);
  const local = read(child) + "\n// Project-specific expectations.\n";
  fs.writeFileSync(child, local);
  const spec = path.join(dir, "claim.spec.js");
  const raw = require(spec);
  raw.fields.priority = { type: "enum", values: ["standard", "urgent"], required: true };
  fs.writeFileSync(spec, "module.exports = " + JSON.stringify(raw) + ";\n");
  run("generate", "claim");
  assert.equal(read(file), original);
  assert.equal(read(child), local);
  execute(root, file);
  execute(root, child);

  // Mutate this isolated generated runtime to prove the new scenario fails
  // when a version bump disappears. Leave the workspace core untouched.
  const factory = path.join(root, "src/core/builders/buildMakeEntity.js");
  fs.writeFileSync(factory, read(factory).replaceAll("version: props.version + 1", "version: props.version"));
  execute(root, file, false);
});

test("a pre-existing Node test is preserved even when it contains unfinished work", (t) => {
  const { root, run } = setup(t);
  run("m", "claim", "-f", "subject:string!");
  const file = path.join(root, "src/modules/claim/tests/claim.test.js");
  const legacy = 'it.todo("review a disputed claim");\n';
  fs.writeFileSync(file, legacy);
  run("generate", "claim");
  assert.equal(read(file), legacy);
});

test("hidden and restricted modules get executable validator and route coverage", () => {
  const spec = (actions) => withPaths(normalizeSpec({
    name: "claim",
    fields: { title: "string" },
    actions,
    bulk: false,
    permissions: { read: "some:other" },
  }));
  const closed = spec([]);
  assert.doesNotMatch(generateRoutesTest(closed), /describe\.each\(EXPECTED_ROUTES\)/);
  assert.match(generateRoutesTest(closed), /404/);
  assert.match(generateValidatorTest(closed), /\bit\(/);
  for (const action of ["find", "restore", "delete"]) {
    assert.match(generateValidatorTest(spec([action])), /\bit\(/, action);
  }
  assert.doesNotMatch(generateRoutesTest(spec(["find"])), /permissions: \["some:other"\]/);
});
