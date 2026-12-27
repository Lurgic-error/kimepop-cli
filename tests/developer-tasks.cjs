const test = require("node:test"),
  assert = require("node:assert/strict");
const path = require("node:path"),
  fs = require("node:fs");
const { matrix } = require("../scripts/acceptance/command-coverage.cjs");
test("every console and CLI task has a searchable procedure, confirmation and test", () => {
  const guide = fs.readFileSync(path.resolve(__dirname, "../docs/DEVELOPER-TASKS.md"), "utf8");
  const sections = guide.split(/^## /m).slice(1);
  assert.equal(sections.length, matrix.length);
  for (const task of matrix) {
    const matches = sections.filter((s) => s.startsWith(task.location + "\n"));
    assert.equal(matches.length, 1, task.location);
    assert.match(matches[0], /1\. .{12,}\n2\. .{12,}\n3\. .{12,}/);
    assert.ok(matches[0].includes(task.terminal?.test || "tests/browser/" + task.test + ".cjs"));
    for (const cmd of new Set(task.node.concat(task.go)))
      assert.ok(matches[0].includes("`" + cmd + "`"), cmd);
    assert.ok(
      require("../commands/handbook")(task.location.toLowerCase()).some(
        (m) => m.path === "docs/DEVELOPER-TASKS.md" && m.title === task.location,
      ),
      task.location,
    );
  }
});
