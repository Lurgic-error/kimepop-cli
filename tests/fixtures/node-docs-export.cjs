// Exercise the project CLI and the console against separate generated folders.
// Only the CLI's folder has its own working documentation parser.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");

const names = ["docs/_generated/API.md", "docs/_generated/openapi.json"];
const prefix = "/stock/v2";
const cli = require.resolve("../../bin/cli");

function fixture(t, workspace = false) {
  const previous = process.env;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp reference ")));
  const base = workspace ? path.join(dir, "services") : dir;
  if (workspace) fs.mkdirSync(base);
  const root = path.join(base, "store");
  const reference = path.join(dir, "oracle");
  const cleanup = [];
  const env = testEnvironment(previous, dir);
  if (previous.CFFIXED_USER_HOME) env.CFFIXED_USER_HOME = previous.CFFIXED_USER_HOME;
  process.env = { ...env, NODE_ENV: "test", LOG_LEVEL: "silent" };
  t.after(async () => {
    try {
      for (const close of cleanup.reverse()) await close();
    } finally {
      process.env = previous;
      fs.rmSync(dir, { force: true, recursive: true, maxRetries: 3 });
    }
  });
  const run = (cwd, ...args) =>
    execFileSync(process.execPath, [cli, ...args], { cwd, timeout: 45000, stdio: "pipe" });
  run(base, "new", "store", "--db", "sqlite");
  run(root, "m", "item", "-f", "title:string!,quantity:integer");
  run(
    root,
    "m",
    "shelf",
    "-f",
    "name:string!",
    "--module-options",
    JSON.stringify({ basePath: "stock-shelves", permissions: { read: "warehouse:read" } }),
  );
  const file = (rel) => path.join(root, rel);
  const read = (rel) => fs.readFileSync(file(rel), "utf8");
  const write = (rel, data) => {
    fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
    fs.writeFileSync(file(rel), data);
  };
  write(".env", "API_PREFIX=" + prefix + "\nOTHER=private-fixture\n");
  function oracle() {
    fs.cpSync(root, reference, { recursive: true });
    const shared = path.resolve(require.resolve("swagger-jsdoc"), "../..");
    const deps = path.join(reference, "node_modules");
    fs.mkdirSync(deps);
    for (const name of fs.readdirSync(shared)) {
      if (name.startsWith(".")) continue;
      if (name === "swagger-jsdoc")
        fs.cpSync(path.join(shared, name), path.join(deps, name), { recursive: true });
      else fs.symlinkSync(path.join(shared, name), path.join(deps, name), "junction");
    }
    run(reference, "docs");
    // Already edited files must never be used as the export or overwritten.
    for (const name of names) write(name, "private-fixture\n");
    const sideEffect =
      'require("node:fs").writeFileSync(' +
      JSON.stringify(file("unexpected")) +
      ', "1"); throw Error("private-fixture");';
    write("kimepop.config.js", sideEffect);
    write(
      "node_modules/swagger-jsdoc/package.json",
      JSON.stringify({ name: "swagger-jsdoc", version: "6.3.0" }),
    );
    write("node_modules/swagger-jsdoc/index.js", sideEffect);
  }
  function verify(bytes) {
    const entries = unzipSync(bytes);
    assert.deepEqual(Object.keys(entries).sort(), names);
    for (const name of names) {
      const data = Buffer.from(entries[name]);
      assert.ok(data.equals(fs.readFileSync(path.join(reference, name))), name + " must match kimepop docs");
      assert.ok(!data.includes("private-fixture"));
      assert.ok(data.includes(prefix + "/items"));
      assert.ok(data.includes(prefix + "/stock-shelves"));
      assert.ok(data.includes("warehouse:read"));
      assert.equal(read(name), "private-fixture\n");
    }
    assert.ok(!fs.existsSync(file("unexpected")), "The console must not load any project JavaScript");
  }
  return { dir, root, env, cleanup, prefix, cli, run, read, write, file, oracle, verify };
}

module.exports = { fixture };
