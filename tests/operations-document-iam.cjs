// Real generated projects and the editor's review/apply contract. No DB mutation.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const go = process.env.KIMEPOP_GO || "kimepop-go";
for (const engine of ["mysql", "mongodb"]) {
  test(engine + " existing project upgrades and adds Go IAM only on explicit review", async (t) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-review-iam-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, "billing");
    const run = (cwd, ...args) => execFileSync(go, args, { cwd, stdio: "pipe" });
    run(dir, "new", "billing", "--db", engine);
    run(root, "m", "product", "-f", "name:string!");
    const hook = path.join(root, "internal/modules/product/hooks.go");
    fs.appendFileSync(hook, "\n// Reviewed extension\n");
    const before = fs.readFileSync(hook, "utf8");
    const budgets = path.join(root, "internal/documentdb/budgets.go");
    const users = path.join(root, "internal/modules/users");
    fs.unlinkSync(budgets);
    const project = require("../gui/project")(root, [go]);
    const review = async (task) => {
      const { revision, design } = project.read();
      return project.review(revision, design, task);
    };
    await assert.rejects(review("add-iam"), /Upgrade the Go service/);
    const upgrade = await review("upgrade");
    assert.ok(!fs.existsSync(budgets) && !fs.existsSync(users));
    project.apply(upgrade.id);
    assert.ok(fs.existsSync(budgets) && !fs.existsSync(users));
    const iam = await review("add-iam");
    assert.ok(!fs.existsSync(users));
    const result = project.apply(iam.id);
    assert.equal(result.design.database, engine);
    assert.deepEqual(
      result.design.modules
        .filter((m) => m.domain === "iam")
        .map((m) => m.name)
        .sort(),
      ["roles", "sessions", "users"],
    );
    assert.throws(() => project.apply(iam.id), /review/);
    await assert.rejects(review("add-iam"), /cannot replace/);
    assert.equal(fs.readFileSync(hook, "utf8"), before);
    run(root, "doctor");
  });
}
