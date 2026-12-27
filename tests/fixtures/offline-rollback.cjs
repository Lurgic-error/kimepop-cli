// Genuine generated revisions in an empty project. No database service is
// started and the browser never receives an apply token for this operation.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");
const { host } = require("./source-history.cjs");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const endpoint = "/fields/revision";

async function bookshop(t, runtime, database = "sqlite") {
  const saved = process.env;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-rollback-")));
  const root = path.join(dir, "bookshop");
  const databaseFile = path.join(dir, "unused.db");
  let server;
  process.env = {
    ...testEnvironment(saved, dir),
    KIMEPOP_GUI_HOME: path.join(dir, "state"),
    ...(go && { KIMEPOP_GO: go, KIMEPOP_GUI_TEST_GO: go }),
    NODE_ENV: "test",
    AUTH_MODE: "dev",
    LOG_LEVEL: "silent",
    DB_DRIVER: database,
    ...(database === "sqlite" && { DATABASE_URL: databaseFile }),
  };
  t.after(async () => {
    try {
      await server?.close();
    } finally {
      process.env = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  const native = runtime === "go";
  const cli = native ? [go] : [process.execPath, require.resolve("../../bin/cli")];
  const run = (...args) =>
    execFileSync(cli[0], [...cli.slice(1), ...args], {
      cwd: args[0] === "new" ? dir : root,
      timeout: 30000,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  run("new", "bookshop", "--db", database);
  run("m", "book", "-f", "title:string!");
  const file = path.join(
    root,
    native ? "internal/modules/book/book.spec.json" : "src/modules/book/book.spec.js",
  );
  const spec = native ? JSON.parse(fs.readFileSync(file, "utf8")) : require(file);
  function addLabel() {
    spec.fields.label = { type: "string" };
    if (native && ["postgres", "sqlite"].includes(database)) spec.fields.label.index = true;
    fs.writeFileSync(file, (native ? "" : "module.exports = ") + JSON.stringify(spec) + "\n");
    run("generate");
  }
  function revisions() {
    const location = path.join(root, native ? "migrations" : "migrations/kimepop");
    return fs.existsSync(location)
      ? fs.readdirSync(location).map((name) => [name, fs.readFileSync(path.join(location, name))])
      : [];
  }
  const sourcePlan = () => run("migrate", "rollback-plan");
  const create = (name) => run("migrate", "create", name);
  server = await host(root);
  const project = () => server.request("/project");
  const input = async () => ({
    revision: (await project()).revision,
    wholeProject: true,
    offlineRollback: true,
  });
  const review = async (fields, code, session) =>
    server.request(endpoint, { ...(await input()), ...fields }, code, session);
  async function duplicate() {
    const body = JSON.stringify(await input());
    const response = await fetch(server.origin + endpoint, {
      method: "POST",
      headers: {
        origin: server.origin,
        "content-type": "application/json",
        "x-kimepop-session": server.session,
      },
      body: '{"revision":"' + randomUUID() + '",' + body.slice(1),
    });
    assert.equal(response.status, 400);
  }
  return {
    server,
    create,
    addLabel,
    project,
    input,
    review,
    duplicate,
    revisions,
    sourcePlan,
    databaseAbsent: () => !fs.existsSync(databaseFile),
    dir,
  };
}
module.exports = { go, bookshop };
