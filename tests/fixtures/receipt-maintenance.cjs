// Synthetic counters in a fresh, private SQLite service. No host database.
const fs = require("node:fs"),
  path = require("node:path");
const { execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { generate } = require("./workflow-service.cjs");

module.exports = async function prepare(t, runtime) {
  const old = process.env.KIMEPOP_GUI_HOME;
  const home = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-cleanup-"));
  process.env.KIMEPOP_GUI_HOME = home;
  t.after(() => {
    if (old === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const { root, env, run, workspace } = await generate(t, runtime, (mod) => {
    mod.statuses = [];
    mod.behavior = { idempotencySeconds: 120 };
  });
  t.after(() => workspace.console.close());
  const go = runtime === "go";
  const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../../bin/cli")];
  const open = () => require("../../gui/project")(root, cli);
  if (go) {
    run("migrate", "create", "baseline");
    run("migrate", "apply");
  } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, stdio: "pipe" });
  fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + env.DATABASE_URL + "\n", { mode: 0o600 });
  const db = new DatabaseSync(env.DATABASE_URL);
  t.after(() => db.close());
  const add = (n, expiry, id = "private-example") => {
    const key = String(n).padStart(64, "a");
    const receipt = {
      request: "2".repeat(64),
      result: "3".repeat(64),
      access: "4".repeat(64),
      id,
      expires: expiry,
    };
    if (go)
      db.prepare("INSERT OR REPLACE INTO kp_receipts VALUES(?,?,?,?,?)").run(
        key,
        receipt.request,
        expiry,
        id,
        receipt.result,
      );
    else
      db.prepare(
        "INSERT OR REPLACE INTO kp_documents(collection,record,payload) VALUES('_request_receipts',?,?)",
      ).run(key, JSON.stringify(receipt));
  };
  add(1, 1);
  add(2, 1);
  add(3, 9999999999);
  const keys = () =>
    db
      .prepare(
        go
          ? "SELECT expires AS until FROM kp_receipts ORDER BY expires"
          : "SELECT json_extract(payload,'$.expires') AS until FROM kp_documents WHERE collection='_request_receipts' ORDER BY until",
      )
      .all()
      .map((row) => row.until);
  return { root, workspace, open, add, keys };
};
