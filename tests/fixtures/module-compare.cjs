// A fresh generated service and a separate, earlier synthetic version.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { host, privateHome } = require("./source-history.cjs");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");
const goBinary = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const runtimes = goBinary ? ["node", "go"] : ["node"];
async function example(t, runtime) {
  const go = runtime === "go";
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-compare-module-")));
  const root = path.join(home, "supply");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  privateHome(t, home);
  const env = testEnvironment(process.env, home);
  const cli = go ? [goBinary] : [process.execPath, require.resolve("../../bin/cli")];
  const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, env, stdio: "pipe" });
  run(home, go ? "new" : "create-project", "supply", "--db", "sqlite");
  run(root, "m", "claim", "-f", "title:string!,rating:integer");
  const file = path.join(
    root,
    go ? "internal/modules/claim/claim.spec.json" : "src/modules/claim/claim.spec.js",
  );
  const raw = fs.readFileSync(file, "utf8");
  const current = go
    ? JSON.parse(raw)
    : require("../../gui/source-inspector").readStaticNodeSpec("claim", raw).spec;
  assert.equal(current.name, "claim");
  const earlier = structuredClone(current);
  delete earlier.fields.rating;
  const changed = structuredClone(earlier);
  // Retain the inferred display column while changing its type.
  changed.fields.title = { type: "text", required: true };
  changed.fields.note = { type: "string", example: "prior-only-marker" };
  const gui = await host(root);
  t.after(() => gui.close());
  const { revision } = await gui.request("/project");
  const base = { revision, module: "claim", baseline: JSON.stringify(earlier) };
  return { go, home, root, cli, env, gui, base, earlier, current, changed, raw, file };
}
module.exports = { example, runtimes };
