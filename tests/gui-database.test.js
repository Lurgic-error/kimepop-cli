const { test } = require("node:test");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

test("Node database selection scaffolds the selected driver and rejects unsupported engines", t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-db-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = (...args) => execFileSync(process.execPath, [path.resolve(__dirname, "../bin/cli.js"), ...args], { cwd, stdio: "pipe" });
  for (const [engine, driver] of Object.entries({ postgres: "pg", mysql: "mysql2", sqlite: "better-sqlite3", mongodb: "mongoose" })) {
    run("new", engine, "--db", engine);
    const file = name => fs.readFileSync(path.join(cwd, engine, name), "utf8");
    const pkg = JSON.parse(file("package.json"));
    assert.ok(pkg.dependencies[driver]);
    assert.equal(pkg.dependencies.mongoose,require("../package.json").devDependencies.mongoose);
    assert.equal(pkg.engines.node,">=20.19.0");
    assert.equal(fs.existsSync(path.join(cwd, engine, ".DS_Store")), false);
    if (engine !== "mongodb") {
      assert.equal(pkg.kimepop.database, engine);
      assert.match(file("src/db.js"), /sql/);
      assert.doesNotMatch(file(".env.example"), /MONGO_URI/);
      assert.doesNotMatch(file("docker-compose.yml"), /mongo-init/);
    }
  }
  assert.throws(() => run("new", "bad", "--db", "bogus"));
  assert.equal(fs.existsSync(path.join(cwd, "bad")), false);
});

test("each runtime retains its database and uses a compatible generator", async () => {
  const { starter, commands, plan } = await import("../gui/web/design.mjs");
  const d = starter();
  d.database = "mongodb";
  assert.deepEqual(commands(plan(d))[0], ["new", d.name, "--db", "mongodb"]);
  d.runtime = "node";
  d.nodeDatabase = "mysql";
  assert.deepEqual(commands(plan(d))[0], ["create-project", d.name, "--db", "mysql"]);
  d.nodeDatabase = "oracle";
  assert.throws(() => plan(d));
});

test("interactive creation asks for a database and accepts numbers, names or the MongoDB default", async () => {
  const { askDatabase } = require("../commands/createProject");
  for (const [answer,expected] of [["2","postgres"],["MySQL","mysql"],["sqlite","sqlite"],["","mongodb"]]) {
    assert.equal(await askDatabase(async prompt => {
      assert.match(prompt,/MongoDB.*PostgreSQL.*MySQL.*SQLite/);
      return answer;
    }),expected);
  }
  await assert.rejects(askDatabase(async () => "unknown"), /Choose/);
});
