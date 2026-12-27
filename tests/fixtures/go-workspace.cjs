// The host and browser use the same private, local Go workspace fixture.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");

module.exports = function workspace(t) {
  const cli = process.env.KIMEPOP_GUI_TEST_GO;
  assert.ok(cli && path.isAbsolute(cli));
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-go-workspace-")));
  const source = path.join(base, "source"),
    output = path.join(base, "orders");
  const owner = path.join(base, "private"),
    envDir = path.join(base, "settings");
  const profile = path.join(owner, "workspace.json"),
    manifest = path.join(source, "workspace.json");
  for (const dir of [source, owner, envDir]) fs.mkdirSync(dir, { mode: 0o700 });
  const hidden = randomBytes(32).toString("hex");
  const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  const definition = {
    services: [
      {
        name: "stock",
        database: "sqlite",
        owns: ["catalog"],
        modules: { product: { name: "product", fields: { title: "string!" } } },
      },
      { name: "billing", database: "sqlite", owns: ["invoices"] },
      { name: "carrier", runtime: "external", metadata: { privateTest: hidden } },
    ],
  };
  save(manifest, definition);
  const selection = { manifest, output, envDir };
  save(profile, selection);
  const original = process.env;
  process.env = {
    ...original,
    KIMEPOP_GO: cli,
    KIMEPOP_GUI_HOME: path.join(base, "console"),
    KIMEPOP_GUI_GO_WORKSPACE: profile,
  };
  t.after(() => {
    process.env = original;
    fs.rmSync(base, { recursive: true, force: true });
  });
  const run = (args, ok = true) => {
    const child = spawnSync(cli, ["workspace", ...args], {
      cwd: base,
      encoding: "utf8",
      timeout: 90000,
      maxBuffer: 4 << 20,
    });
    assert.equal(
      child.status === 0,
      ok,
      "Unexpected workspace command result for " + (path.isAbsolute(args[0]) ? "create" : args[0]),
    );
    return child.stdout;
  };
  function publicOnly(value) {
    const text = JSON.stringify(value);
    for (const token of [
      base,
      hidden,
      "DATABASE_URL",
      "JWT_AUDIENCE",
      "privateTest",
      "postgres://",
      "sqlite://",
    ])
      assert.ok(!text.includes(token), "The response must use public workspace fields only");
  }
  return {
    cli,
    base,
    source,
    owner,
    output,
    profile,
    manifest,
    envDir,
    hidden,
    save,
    definition,
    selection,
    run,
    publicOnly,
  };
};
