// Use disposable generated services for selection and dependency lookup only.
// No service entry point, dependency body or npm hook runs in these checks.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const test = require("node:test");
const cli = require.resolve("../bin/cli");
const { checkDevelopment } = require("../commands/localTools");

function service(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-service-scope-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "orders");
  const run = (cwd, ...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env: { HOME: base, TMPDIR: base, PATH: process.env.PATH },
      stdio: "pipe",
      encoding: "utf8",
      timeout: 30000,
    });
  assert.equal(run(base, "new", "orders", "--db", "sqlite").status, 0, "generate service");
  return { base, root, run };
}

test(
  "local commands select their own service, including when called from a module",
  { timeout: 120000 },
  (t) => {
    const { root, run } = service(t);
    assert.equal(run(root, "m", "order", "-f", "name:string!").status, 0);
    const module = path.join(root, "src/modules/order");
    const nested = path.join(root, "services", "billing");
    fs.mkdirSync(path.join(nested, "src/core"), { recursive: true });
    fs.writeFileSync(path.join(nested, "package.json"), JSON.stringify({ name: "billing" }));
    fs.writeFileSync(path.join(nested, "kimepop.config.js"), "module.exports = {}");
    for (const cmd of ["test", "serve", "dev"]) {
      const valid = run(module, cmd, "--dry-run");
      assert.equal(valid.status, 0);
      assert.ok(valid.stdout.includes(cmd === "test" ? "jest" : "src/index.js"));
      const other = run(path.join(nested, "src/core"), cmd, "--dry-run");
      assert.equal(other.status, 1, "cannot cross a partially installed service for " + cmd);
      assert.equal(other.stdout, "");
      assert.match(other.stderr, /service|project/i);
      assert.ok(!other.stderr.includes(nested));
    }
  },
);

test("a partial direct package cannot fall through to an enclosing installation", { timeout: 60000 }, (t) => {
  const { base, root } = service(t);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const local = path.join(root, "node_modules");
  function dependency(dir, name, entry = true) {
    const mod = path.join(dir, name);
    fs.mkdirSync(mod, { recursive: true });
    fs.writeFileSync(path.join(mod, "package.json"), JSON.stringify({ name }));
    if (entry)
      fs.writeFileSync(
        path.join(mod, "index.js"),
        "throw Error('Dependency must never be loaded during planning');",
      );
    return mod;
  }
  for (const name of Object.keys(pkg.dependencies)) {
    if (name === "express") continue;
    const target = dependency(path.join(base, "shared"), name);
    const link = path.join(local, name);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link, "junction");
  }
  dependency(local, "express", false);
  const outer = dependency(path.join(base, "node_modules"), "express");
  const requireFromService = createRequire(path.join(root, "src/index.js"));
  assert.equal(requireFromService.resolve("express"), path.join(outer, "index.js"));
  assert.throws(() => checkDevelopment(root), /install|npm ci/i);
  // A new command checks the repaired local installation. Avoid carrying
  // the previous resolver's module cache across the two invocations.
  dependency(local, "express");
  const checked = spawnSync(
    process.execPath,
    [
      "-e",
      "require(process.argv[1]).checkDevelopment(process.cwd())",
      require.resolve("../commands/localTools"),
    ],
    {
      cwd: root,
      env: { HOME: base, TMPDIR: base, PATH: process.env.PATH },
      stdio: "pipe",
      timeout: 20000,
    },
  );
  assert.equal(checked.status, 0, "accept explicit package links and a repaired direct install");
});
