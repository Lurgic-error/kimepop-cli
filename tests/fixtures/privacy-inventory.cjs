const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");
const { host, privateHome } = require("./source-history.cjs");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const runtimes = go ? ["node", "go"] : ["node"];
async function fixture(t, runtime, { large = false } = {}) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-report-public-")));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const env = testEnvironment(process.env, temp);
  privateHome(t, temp);
  const root = path.join(temp, "sample");
  const g = runtime === "go";
  const cli = g ? [go] : [process.execPath, require.resolve("../../bin/cli")];
  const run = (cwd, ...args) =>
    execFileSync(cli[0], [...cli.slice(1), ...args], {
      cwd,
      env,
      stdio: "pipe",
      timeout: 60000,
      maxBuffer: 16 << 20,
      encoding: "utf8",
    });
  run(temp, g ? "new" : "create-project", "sample", "--db", "sqlite");
  run(
    root,
    "m",
    "claim",
    "-f",
    "title:string!,email:email,score:integer,contact:object(phone:phone,postcode:string),privateKey:string,internalMemo:string,tags:string[]" +
      (large ? ",billingReference:string,deliveryReference:string,displayLabel:string" : ""),
    ...(g ? ["--export", "title"] : []),
  );
  // Exactly ten and sixteen top-level fields. The second budget also
  // counts an omitted field, despite just fifteen being public.
  const more = large
    ? ",privateKey:string" + Array.from({ length: 13 }, (_, i) => ",cost" + (i + 1) + ":integer").join("")
    : "";
  run(root, "m", "team", "-f", "title:string!,amount:integer" + more);
  const file = path.join(
    root,
    g ? "internal/modules/claim/claim.spec.json" : "src/modules/claim/claim.spec.js",
  );
  const original = fs.readFileSync(file, "utf8");
  const spec = g
    ? JSON.parse(original)
    : require("../../gui/source-inspector").readStaticNodeSpec("claim", original).spec;
  assert.equal(spec.name, "claim");
  spec.fields.title.example = "authored-example-never-shown";
  spec.fields.internalMemo.internal = true;
  const saved = (g ? "" : "module.exports = ") + JSON.stringify(spec) + (g ? "" : ";") + "\n";
  fs.writeFileSync(file, saved);
  const gui = await host(root);
  t.after(() => gui.close());
  const { revision } = await gui.request("/project");
  return { gui, root, revision, file, saved, run: (...args) => run(root, ...args), g };
}
module.exports = { runtimes, fixture };
