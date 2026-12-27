// Private SQLite test projects only. Credentials are generated per test and
// child processes get a fresh environment. No deployment profile is inherited.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");
const { browserType } = require("./fixture-engine.cjs");
const managed = require("../fixtures/managed-service.cjs");
const serve = require("../../gui/server");

const key = () => randomBytes(40).toString("hex");

function isolate(t, options = {}) {
  const original = process.env;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-admin-actions-"));
  const root = path.join(tmp, "catalog");
  const cli = original.KIMEPOP_GUI_TEST_GO || original.KIMEPOP_GO || "kimepop-go";
  const clean = testEnvironment(original, tmp);
  const env = {
    ...clean,
    GOPROXY: "off",
    GOFLAGS: "-p=1",
    KIMEPOP_GO: cli,
    KIMEPOP_GUI_TEST_GO: cli,
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(root, "service.db"),
    AUTH_MODE: "jwt",
    JWT_SECRET: key(),
    ...options,
  };
  process.env = env;
  t.after(() => {
    process.env = original;
    fs.rmSync(tmp, { force: true, recursive: true, maxRetries: 3 });
  });
  return { root, tmp, env, cli };
}

function project(t, runtime = "go", options) {
  const { root, tmp, env, cli } = isolate(t, options);
  function run(...args) {
    const executable = runtime === "go" ? [cli] : [process.execPath, require.resolve("../../bin/cli")];
    const result = spawnSync(executable[0], [...executable.slice(1), ...args], {
      cwd: args[0] === "new" ? tmp : root,
      env,
      stdio: "pipe",
      timeout: 90000,
    });
    assert.equal(result.status, 0, "Expected generated service command to succeed · " + args[0]);
  }
  run("new", "catalog", "--db", env.DB_DRIVER);
  return { root, env, run };
}

async function open(t, root, options = {}) {
  const server = await serve({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await browserType.launch({ env: { ...testEnvironment(process.env, os.tmpdir()) } });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 920 },
    reducedMotion: "reduce",
    ...options,
  });
  page.setDefaultTimeout(18000);
  const origin = "http://127.0.0.1:" + server.address().port;
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  t.after(() => assert.deepEqual(errors, [], "Uncaught browser errors"));
  const main = page.locator("#editor");
  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).first();
  const click = (name, scope) => button(name, scope).click();
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const form = page.locator("dialog[open]").last();
  const field = (name, scope = form) => scope.getByLabel(name, { exact: true });
  const fill = async (name, value, scope) => {
    try {
      await field(name, scope).fill(value);
    } catch {
      throw Error("Could not fill admin field · " + name);
    }
  };
  const route = async (view) => {
    await click("Console");
    await page
      .locator('[data-view="' + view + '"]')
      .first()
      .click();
    await page.waitForURL((url) => url.searchParams.get("view") === view);
  };
  const back = async (view) => {
    await page.goBack();
    await page.waitForURL((url) => url.searchParams.get("view") === view);
  };
  const post = (url, action, body = {}) =>
    page.evaluate(
      async ({ url, action, body, id }) => {
        const headers = {
          "Content-Type": "application/json",
          "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
        };
        const send = (endpoint, data) =>
          fetch("/" + endpoint, { method: "POST", headers, body: JSON.stringify(data) });
        const { revision } = await (await send("project", {})).json();
        const result = await send(url, { action, id, revision, confirmed: true, ...body });
        return result.ok ? await result.json() : { error: result.status };
      },
      { url, action, body, id: randomUUID() },
    );
  const shot = async (tag) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "admin-" + tag + ".png") });
  };
  await page.goto(origin);
  await click("Open project");
  await click("Choose folder…");
  await button("Review changes").waitFor();
  return {
    page,
    main,
    origin,
    button,
    click,
    dialog,
    form,
    field,
    fill,
    route,
    back,
    post,
    shot,
    start: () => managed(post, "start"),
    stop: () => managed(post, "stop"),
  };
}

module.exports = { key, project, open, isolate };
