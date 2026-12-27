// A driver build and upgrade prove the source contract only. This suite never
// opens a vendor connection and cannot satisfy the separate live gate.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { childEnvironment, run } = require("../scripts/vendor-live/fixture.cjs");
const prepare = require("../scripts/vendor-live/project.cjs");

test("standard document source upgrades without vendor credentials", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-offline-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = childEnvironment(process.env);
  const cli = path.join(dir, "kimepop-go");
  run("Build generator", "go", ["build", "-o", cli, "./cmd/kimepop-go"], {
    cwd: path.resolve(__dirname, ".."), env,
  });
  for (const engine of ["oracle", "sqlserver"]) {
    await t.test(engine + " generated builds, upgrade preview, authored hook, migration plan and absent target", (t) => {
      const project = path.join(dir, engine);
      fs.mkdirSync(project);
      t.after(() => fs.rmSync(project, { recursive: true, force: true }));
      const { cwd, upgrade } = prepare(engine, project, env, cli);
      upgrade();
      run("Missing target", cli, ["migrate", "apply"], { cwd, env, expectFailure: /unsupported storage configuration/ });
    });
  }
});
