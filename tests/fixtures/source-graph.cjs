const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { host, privateHome } = require("./source-history.cjs");

function fixture(t, go) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-graph-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  privateHome(t, home);
  const root = path.join(home, "warehouse");
  const cli = go
    ? [process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO]
    : [process.execPath, require.resolve("../../bin/cli")];
  assert.ok(cli[0], "Use a matching Go launcher.");
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(process.env, home);
  env.GOPROXY = "off";
  function run(...args) {
    const res = spawnSync(cli[0], [...cli.slice(1), ...args], {
      env,
      cwd: args[0] === "new" ? home : root,
      timeout: 60000,
      encoding: "utf8",
    });
    assert.equal(res.status, 0, "Run " + args[0]);
    return res.stdout;
  }
  run("new", "warehouse", "--db", "sqlite");
  function modules() {
    run("m", "category", "-f", "title:string!");
    run("m", "product", "-f", "name:string!,categoryId:ref(category)!");
  }
  async function open() {
    const app = await host(root);
    t.after(app.close);
    return app;
  }
  const prefix = go ? "internal/modules" : "src/modules";
  const spec = (name) => path.join(root, prefix, name, name + ".spec." + (go ? "json" : "js"));
  const marker = "Marker" + randomUUID().replaceAll("-", "");
  function read(name) {
    const raw = fs.readFileSync(spec(name), "utf8");
    return JSON.parse(go ? raw : require("../../gui/source-inspector").staticNodeSpec(raw).json);
  }
  function write(name, body) {
    fs.mkdirSync(path.dirname(spec(name)), { recursive: true });
    fs.writeFileSync(
      spec(name),
      (go ? "" : "module.exports = ") + JSON.stringify(body, null, 2) + (go ? "\n" : ";\n"),
    );
  }
  function redact() {
    const p = read("product");
    p.fields.accessToken = { ...p.fields.categoryId };
    p.fields.name.example = marker;
    write("product", p);
    write("sessionToken", { name: "sessionToken", fields: { description: { type: "string" } } });
  }
  return { home, root, cli, run, open, modules, spec, read, write, redact, marker };
}
module.exports = { fixture };
