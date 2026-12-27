// Real, generated, standalone test service with local installed dependencies.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");
const { host } = require("./source-history.cjs");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function fixture(t) {
  const previous = process.env;
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-reload-")));
  const root = path.join(tmp, "orders");
  const env = testEnvironment(previous, tmp);
  if (previous.CFFIXED_USER_HOME) env.CFFIXED_USER_HOME = previous.CFFIXED_USER_HOME;
  process.env = {
    ...env,
    NODE_ENV: "development",
    APP_ENV: "development",
    AUTH_MODE: "dev",
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(tmp, "only.db"),
    LOG_LEVEL: "silent",
  };
  let app;
  t.after(async () => {
    await app?.close();
    process.env = previous;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const run = (cwd, ...args) => execFileSync(process.execPath, args, { cwd, stdio: "pipe" });
  const cli = require.resolve("../../bin/cli");
  run(tmp, cli, "new", "orders", "--db", "sqlite");
  run(root, cli, "m", "ticket", "-f", "name:string!");
  const file = (rel) => path.join(root, rel);
  const pkg = JSON.parse(fs.readFileSync(file("package.json")));
  for (const name of new Set(["express", "mongoose", "dotenv", ...Object.keys(pkg.dependencies)])) {
    const local = env.NODE_PATH.split(path.delimiter).find(
      (dir) => dir && fs.existsSync(path.join(dir, name, "package.json")),
    );
    assert.ok(local, "Install test dependencies for " + name);
    const target = file("node_modules/" + name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(path.resolve(local, name), target, "junction");
  }
  run(root, "src/db.js", "migrate");
  app = await host(root);
  const { revision } = await app.request("/project");
  const op = (input, expected = 200) => app.request("/operations", input, expected);
  const prepare = async (action) => ({
    action,
    revision,
    confirmed: true,
    prepared: true,
    ...(await op({ action: "reserveOperation", operation: action })),
  });
  const status = () => op({ action: "status", packages: true });
  const until = async (predicate) => {
    const deadline = Date.now() + 70000;
    while (Date.now() < deadline) {
      const data = await status();
      if (predicate(data)) return data;
      await wait(250);
    }
    const data = await status();
    assert.fail(
      "Server condition timed out " +
        JSON.stringify([
          data.server.status,
          data.reload?.state,
          data.runs.slice(0, 2).map((r) => [r.title, r.status, r.message]),
        ]),
    );
  };
  // Change a real application response. A .spec.js file stays strict JSON.
  let batch = 0;
  const change = () => {
    const source = file("src/app.js");
    const text = fs.readFileSync(source, "utf8");
    const hook = "const app = express();";
    assert.ok(text.includes(hook));
    const program = text.replace(/\n  app\.use\(.*X-Local-Edit.*\);/, "");
    fs.writeFileSync(
      source,
      program.replace(
        hook,
        hook + '\n  app.use((_req, res, next) => { res.set("X-Local-Edit", "' + ++batch + '"); next(); });',
      ),
    );
  };
  return { app, env, file, root, status, change, op, prepare, until, revision, wait };
}
module.exports = { fixture };
