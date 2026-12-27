const { publishRule, availableReleases, adoptRelease } = require("../../gui/web/rule-library.mjs");
const series = "1a23456789abcdef1a23456789abcdef";
const publication = (version) => ({
  series,
  version,
  rule: { id: "minimum", condition: { field: "units", op: "gte", value: version === 1 ? "2" : "5" } },
  inputs: [{ name: "units", type: "integer" }],
});
async function design(runtime = "node") {
  const { blank, field, moduleSpec } = await import("../../gui/web/design.mjs");
  const src = moduleSpec("threshold"),
    dst = moduleSpec("claim");
  src.fields = [field("units", "integer", true)];
  src.behavior = { workflowPolicy: { version: 1, rules: [{ ...publication(1).rule, onWrite: true }] } };
  dst.fields = [field("quantity", "integer", true), field("comment", "text", false)];
  return { ...blank(), database: "sqlite", nodeDatabase: "sqlite", name: "review", runtime, modules: [src, dst] };
}
async function pinned(runtime = "node") {
  const d = await design(runtime),
    [src, dst] = d.modules;
  src.behavior.ruleLibrary = publishRule(d, src, "minimum", series);
  const [release] = availableReleases(d, dst);
  const copied = adoptRelease(d, dst, release, { id: "minimumClaim", mapping: { units: "quantity" } });
  dst.behavior = {
    workflowPolicy: { version: 1, rules: [{ ...copied.rule, onWrite: true }] },
    ruleLibrary: copied.library,
  };
  return d;
}
module.exports = { design, pinned, series, publication };

async function project(t, d) {
  const { commands, plan } = await import("../../gui/web/design.mjs");
  const { execFileSync } = require("node:child_process");
  const path = require("node:path"),
    fs = require("node:fs"),
    os = require("node:os");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-library-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, d.name);
  const go = d.runtime === "go";
  const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../../bin/cli")];
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(process.env, cwd);
  const call = (dir, ...argv) =>
    execFileSync(cli[0], [...cli.slice(1), ...argv], { cwd: dir, env, stdio: "pipe", timeout: 90000 });
  const [create, ...modules] = commands(plan(d));
  call(cwd, ...create);
  const run = (...argv) => call(root, ...argv);
  const folder = (name) => path.join(root, go ? "internal/modules" : "src/modules", name);
  const raw = (name) => {
    const text = fs.readFileSync(path.join(folder(name), name + (go ? ".spec.json" : ".spec.js")), "utf8");
    return go ? JSON.parse(text) : require("../../gui/source-inspector").readStaticNodeSpec(name, text).spec;
  };
  return { root, run, cli, modules, folder, raw };
}
module.exports.project = project;
