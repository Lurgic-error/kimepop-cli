const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { privateHome, host } = require("./source-history.cjs");

// Exercise each runtime's actual CLI, then open only its private fixture.
function fixture(t, go) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-regenerate-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  privateHome(t, home);
  const root = path.join(home, "catalogue");
  const cli = go
    ? [process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO]
    : [process.execPath, require.resolve("../../bin/cli")];
  assert.ok(cli[0], "Set KIMEPOP_GUI_TEST_GO to a verified local launcher.");
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(process.env, home);
  env.GOPROXY = "off";
  function run(...args) {
    const result = spawnSync(cli[0], [...cli.slice(1), ...args], {
      cwd: args[0] === "new" ? home : root,
      env,
      timeout: 60000,
    });
    assert.equal(result.status, 0, "Run " + args[0]);
  }
  run("new", "catalogue", "--db", "sqlite");
  run("m", "product", "-f", "name:string!");
  run("add-sub-module", "product", "note", "-f", "body:string!");
  run("m", "supplier", "-f", "code:string!");
  const prefix = go ? "internal/modules/" : "src/modules/";
  const filename = (name) => prefix + name + "/" + name.split("/").at(-1) + ".spec." + (go ? "json" : "js");
  function change(name, field = "memo") {
    const rel = filename(name);
    const current = fs.readFileSync(path.join(root, rel), "utf8");
    assert.ok(current.includes('"fields": {'));
    fs.writeFileSync(
      path.join(root, rel),
      current.replace('"fields": {', '"fields": {\n    "' + field + '": {"type":"string"},'),
    );
  }
  const output = (name) => prefix + name + (go ? "/module_gen.go" : "/_generated/schema.js");
  const authored = prefix + "supplier/" + (go ? "hooks.go" : "tests/supplier.test.js");
  fs.appendFileSync(path.join(root, authored), "\n// Authored note preserved by scoped regeneration\n");
  async function launch() {
    const server = await host(root);
    t.after(server.close);
    return server;
  }
  return { root, home, run, change, authored, filename, output, launch };
}
module.exports = { fixture };
