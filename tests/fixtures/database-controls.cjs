const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { host, privateHome } = require("./source-history.cjs");
const { fixture } = require("./database-review.cjs");
const { controls, button } = require("./operation-controls.cjs");

// Use the same generated service, real builder and per-project private storage
// as the schema review tests. Each case gets its own SQLite file or no target.
async function databaseControls(
  t,
  runtime,
  { cohort = "index-pair", database = "sqlite", prepare, target } = {},
) {
  const previous = { ...process.env };
  t.after(() => {
    process.env = previous;
  });
  delete process.env.DATABASE_URL;
  delete process.env.DB_DRIVER;
  const project = fixture(t, runtime, cohort, database);
  const { root } = project;
  privateHome(t, path.dirname(root));
  const home = process.env.KIMEPOP_GUI_HOME;
  if (database === "sqlite") process.env.DATABASE_URL = "review.db";
  if (target) process.env.DATABASE_URL = target;
  const sqlite = (file = "review.db") => new DatabaseSync(path.join(root, file));
  if (prepare) await prepare({ ...project, sqlite });
  const app = await host(root);
  t.after(() => app.close());
  const ui = await controls(t, app);
  const directory = () => {
    const dirs = fs.readdirSync(home, { withFileTypes: true }).filter((e) => e.isDirectory());
    assert.equal(dirs.length, 1);
    return path.join(home, dirs[0].name);
  };
  const state = () => app.request("/database", { action: "read" });
  const waitFor = (text, scope = ui.page) => scope.getByText(text).first().waitFor();
  const seen = [];
  ui.page.on("request", (r) => {
    if (r.method() !== "POST" || r.url() !== app.origin + "/database") return;
    const { action, id, operation } = r.postDataJSON();
    seen.push({ action, id, operation });
  });
  const reply = async (endpoint, activate, status = 200, check = () => true) => {
    const [response] = await Promise.all([
      ui.page.waitForResponse(
        (r) =>
          r.url() === app.origin + endpoint &&
          r.request().method() === "POST" &&
          check(r.request().postDataJSON()),
        { timeout: 130000 },
      ),
      activate(),
    ]);
    assert.equal(response.status(), status, endpoint + " expected response");
    return status === 200 ? response.json() : response.text();
  };
  return { ...project, ...ui, app, state, sqlite, directory, waitFor, reply, seen };
}
module.exports = { databaseControls, button };
