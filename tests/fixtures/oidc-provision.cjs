// A generated consumer with one pending profile, never a real issuer or credential.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomBytes } = require("node:crypto");
const { privateHome, host } = require("./source-history.cjs");
const binary = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const node = require.resolve("../../bin/cli");

async function fixture(t, go) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-review-provider-")));
  const folder = path.join(base, "registry");
  const pending = path.join(folder, "pending");
  const root = path.join(base, "inventory");
  const old = process.env.KIMEPOP_GUI_OIDC_DIR;
  t.after(() => {
    if (old === undefined) delete process.env.KIMEPOP_GUI_OIDC_DIR;
    else process.env.KIMEPOP_GUI_OIDC_DIR = old;
    fs.rmSync(base, { recursive: true, force: true });
  });
  privateHome(t, base);
  fs.mkdirSync(pending, { recursive: true, mode: 0o700 });
  process.env.KIMEPOP_GUI_OIDC_DIR = folder;
  const env = {
    ...require("../../scripts/verify-gui.cjs").testEnvironment(process.env, base),
    KIMEPOP_NODE_CLI: node,
  };
  // Keep the original test binary. This fixture does not rebuild a CLI.
  function run(cwd, args, inside = folder, values) {
    const r = spawnSync(go ? binary : process.execPath, [...(go ? [] : [node]), ...args], {
      cwd,
      env: { ...env, KIMEPOP_GUI_OIDC_DIR: inside },
      encoding: "utf8",
      timeout: 60000,
      input: values ? JSON.stringify(values) : "",
    });
    assert.equal(r.status, 0, "generated consumer or provider command failed at " + args.join(" "));
    return r.stdout;
  }
  run(
    base,
    go
      ? ["new", "inventory", "--enterprise", "--db", "sqlite"]
      : ["create-project", "inventory", "--db", "sqlite"],
  );
  run(root, ["m", "item", "-f", "title:string!"]);
  const values = {
    OIDC_DISCOVERY: "true",
    AUTH_MODE: "jwt",
    JWT_ISSUER: "https://private.example.invalid",
    JWT_AUDIENCE: "private-sales",
    TENANT_ID: "east",
    SERVICE_PURPOSE: "shipping",
    KIMEPOP_OIDC_CLIENT_ID: "private-consumer",
    KIMEPOP_OIDC_CLIENT_SECRET: randomBytes(32).toString("hex"),
    KIMEPOP_OIDC_PERMISSIONS: "item:read item:create",
  };
  function stage(input = values) {
    run(root, ["oidc-profile", "--install"], pending, input);
  }
  stage();
  const [name] = fs.readdirSync(pending);
  const installed = path.join(folder, name);
  const source = path.join(pending, name);
  const gui = await host(root);
  t.after(() => gui.close());
  const { revision } = await gui.request("/project");
  const safe = (v) => {
    const data = JSON.stringify(v);
    for (const key of [
      root,
      folder,
      values.KIMEPOP_OIDC_CLIENT_SECRET,
      values.KIMEPOP_OIDC_CLIENT_ID,
      values.JWT_ISSUER,
      values.JWT_AUDIENCE,
      values.SERVICE_PURPOSE,
    ])
      assert.ok(!data.includes(key), "keep private provider data off the public surface");
  };
  return {
    base,
    root,
    folder,
    source,
    installed,
    stage,
    gui,
    revision,
    values,
    safe,
    run: (...args) => run(root, ["oidc-profile", ...args]),
  };
}
module.exports = { fixture, binary };
