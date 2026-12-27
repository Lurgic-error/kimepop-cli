const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");
test(
  "staging an index previews the actual module, generated Go and independent SQL delta",
  { skip: !process.env.KIMEPOP_GUI_TEST_GO },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-review-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, "designer"),
      go = process.env.KIMEPOP_GUI_TEST_GO;
    const run = (cwd, ...args) => execFileSync(go, args, { cwd, stdio: "pipe", encoding: "utf8" });
    run(dir, "new", "designer", "--db", "postgres");
    run(root, "m", "survey", "-f", "rating:integer!");
    const project = require("../gui/project")(root, [go]);
    const { revision, design } = project.read();
    design.modules[0].fields[0].options = { index: true };
    const plan = await project.review(revision, design);
    assert.equal(project.read().revision, revision);
    assert.ok(plan.files.some((f) => f.path.endsWith(".go") && f.diff?.includes("rating")));
    assert.equal(plan.delta.added.filter((x) => x.includes("rating") && x.includes("INDEX")).length, 1);
    const saved = project.apply(plan.id);
    assert.notEqual(saved.revision, revision);
    assert.ok(run(root, "migrate", "diff").includes(plan.delta.added[0]));
    for (let i = 0; i < 2; i++)
      assert.equal((await project.review(saved.revision, saved.design)).files.length, 0);
  },
);
test("review hides private, oversized, binary and unrelated files", () => {
  const { diffText } = require("../gui/change-review");
  for (const [rel, text] of [
    [".env", "private"],
    ["internal/domain/app/rules.go", "private"],
    ["internal/modules/order/generated.go", "password = private"],
    ["internal/modules/order/generated.go", "a\0b"],
    ["internal/modules/order/generated.go", "a".repeat(300000)],
  ])
    assert.equal(diffText({ rel, next: { data: Buffer.from(text) } }), undefined);
});
