const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
module.exports = function references(t) {
  const { root, run } = require("./database-review.cjs").fixture(t, "node", "index-pair", "sqlite");
  const file = path.join(root, "sample.db");
  const env = {
    ...require("../../scripts/verify-gui.cjs").testEnvironment(process.env, root),
    DATABASE_URL: file,
    DB_DRIVER: "sqlite",
    NODE_ENV: "test",
    KIMEPOP_MIGRATION_ACTOR: "local-test",
  };
  fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + file + "\n");
  execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, stdio: "pipe" });
  const db = new (require("node:sqlite").DatabaseSync)(file);
  t.after(() => db.close());
  const add = (type, id, data) =>
    db
      .prepare("INSERT INTO kp_documents(collection,record,payload) VALUES(?,?,?)")
      .run(type, id, JSON.stringify({ _id: id, [type + "Id"]: id, ...data }));
  add("crmRecord", "a", { label: "private-test-label", score: 1 });
  add("crmSurvey", "b", { recordId: "a", rating: 3 });
  const call = (...args) => run(args, { env });
  // Re-read the schema cookie after DDL on a different connection.
  const keys = () => {
    db.prepare("SELECT count(*) FROM sqlite_schema").get();
    return db.prepare("pragma foreign_key_list(kp_documents)").all();
  };
  return { root, run, env, call, db, keys, add };
};
