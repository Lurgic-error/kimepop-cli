const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const base = path.resolve(__dirname, "../..");
const { discover, verify, matrix, render } = require("../../scripts/acceptance/command-coverage.cjs");

const inventory = discover();
test("guided initialization, provider installation, documentation and offline rollback link to their own runtime tools", () => {
  for (const [runtime, command, host, journey] of [
    ["go", "init", "go-init", "go-tools"],
    ["go", "docs", "go-tools", "go-tools"],
    ["node", "docs", "node-docs", "node-docs-export"],
    ...["node", "go"].flatMap((runtime) => [
      [runtime, "oidc-profile", "oidc-provision", "oidc-provision"],
      [runtime, "migrate rollback-plan", "migrations", "offline-rollback"],
    ]),
  ]) {
    const row = matrix.find((entry) => entry[runtime].includes(command));
    assert.equal(row?.host, host, runtime + " " + command + " host");
    assert.equal(row?.test, journey, runtime + " " + command + " journey");
  }
});
test("every public CLI command, alias and documented switch has an explicit disposition", () => {
  assert.ok(inventory.go.commands.includes("workspace"));
  assert.ok(inventory.node.commands.includes("workflow set"));
  assert.ok(inventory.node.commands.includes("m"));
  for (const verb of [
    "migrate rollback-plan",
    "references status",
    "indexes apply",
    "tenant-operation review",
  ])
    assert.ok(inventory.node.commands.includes(verb), verb);
  for (const verb of ["workflow show", "workspace sync", "migrate inspect", "migrate rollback-plan"])
    assert.ok(inventory.go.commands.includes(verb), verb);
  assert.ok(inventory.node.options.includes("permissions explain --grants"));
  assert.ok(inventory.go.options.includes("--offline"));
  assert.ok(!inventory.node.commands.includes("build-service"));
  assert.ok(!inventory.node.commands.includes("preview-index"));
  assert.doesNotThrow(() => verify(inventory, matrix));
});

test("new options, orphaned commands and incorrect runtime claims fail the coverage check", () => {
  for (const [runtime, key, value] of [
    ["node", "commands", "migrate test-upgrade"],
    ["node", "options", "test --overwrite"],
    ["go", "commands", "test-upgrade"],
    ["go", "options", "--overwrite"],
  ]) {
    const state = structuredClone(inventory);
    state[runtime][key].push(value);
    assert.throws(() => verify(state, matrix), new RegExp(value));
  }
  const state = structuredClone(inventory);
  state.go.commands = state.go.commands.filter((command) => command !== "sdk");
  assert.throws(() => verify(state, matrix), /sdk/);
});

test("duplicate claims and missing browser or host evidence cannot silently pass", () => {
  assert.throws(() => verify(inventory, [...matrix, matrix[0]]), /duplicate/i);
  for (const key of ["host", "view", "test"]) {
    const busted = structuredClone(matrix);
    busted[0][key] = "missing-path";
    assert.throws(() => verify(inventory, busted), /missing-path/);
  }
});

test("the checked-in guide matches the verified command list and gives an access path for each example", () => {
  verify(inventory, matrix);
  const guide = render(inventory, matrix);
  assert.equal(fs.readFileSync(path.join(base, "docs/CLI-SURFACES.md"), "utf8"), guide);
  assert.match(guide, /--allow-dirty/);
  assert.match(guide, /--force/);
  assert.match(guide, /workspace sync/);
  assert.match(guide, /rollback-check/);
  assert.match(guide, /workflow simulate/);
  assert.match(guide, /references/);
  assert.match(guide, /tests\/browser\/api-key-operator.cjs/);
});
