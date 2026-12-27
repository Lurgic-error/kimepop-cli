const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

module.exports = function csvFixture(t, go) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-csv-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "ledger"),
    dbFile = path.join(root, "items.db");
  const cli = go
    ? [process.env.KIMEPOP_GO || "kimepop-go"]
    : [process.execPath, require.resolve("../bin/cli")];
  const env = {
    ...process.env,
    DATABASE_URL: dbFile,
    KIMEPOP_MIGRATION_ACTOR: "tester",
    KIMEPOP_GUI_HOME: path.join(tmp, "private"),
  };
  const run = (cwd, args, options = {}) =>
    execFileSync(cli[0], [...cli.slice(1), ...args], {
      cwd,
      env,
      stdio: "pipe",
      encoding: "utf8",
      ...options,
    });
  run(tmp, ["new", "ledger", "--db", "sqlite"]);
  run(root, [
    "m",
    "ticket",
    "-f",
    "title:string!,units:integer,active:boolean,rate:number,memo:text,priority:enum(low,high),source:string,privateCode:string",
  ]);
  const file = path.join(
    root,
    go ? "internal/modules/ticket/ticket.spec.json" : "src/modules/ticket/ticket.spec.js",
  );
  const spec = go ? JSON.parse(fs.readFileSync(file, "utf8")) : require(file);
  spec.fields.privateCode = { type: "string", internal: true };
  spec.fields.title = { type: "string", required: true, minLength: 4, unique: true };
  spec.fields.source = { type: "string", default: "untouched" };
  fs.writeFileSync(
    file,
    (go ? "" : "module.exports = ") + JSON.stringify(spec, null, 2) + (go ? "\n" : ";\n"),
  );
  run(root, ["generate"]);
  if (go) {
    run(root, ["migrate", "create", "baseline"]);
    run(root, ["migrate", "apply"]);
  } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, stdio: "pipe" });
  const db = require("better-sqlite3")(dbFile);
  t.after(() => db.close());
  for (const [id, title, archived] of [
    ["R-01", "old", false],
    ["R-02", "valid title", false],
    ["R-03", "archived title", true],
  ]) {
    const row = JSON.stringify({
      _id: id,
      ticketId: id,
      version: 1,
      title,
      privateCode: "never-export",
      isArchived: archived,
    });
    db.prepare(
      go
        ? "INSERT INTO kp_records VALUES ('ticket',?,1,?)"
        : "INSERT INTO kp_documents VALUES ('ticket',?,?)",
    ).run(id, row);
  }
  const records = () =>
    db
      .prepare(
        go
          ? "SELECT data AS row FROM kp_records WHERE module='ticket' ORDER BY id"
          : "SELECT payload AS row FROM kp_documents WHERE collection='ticket' ORDER BY record",
      )
      .all()
      .map((r) => JSON.parse(r.row));
  const audit = () =>
    db
      .prepare(
        go
          ? "SELECT count(*) AS n FROM kp_audit WHERE module='ticket'"
          : "SELECT count(*) AS n FROM kp_documents WHERE collection='auditLog'",
      )
      .get().n;
  const setVersion = (v) =>
    db
      .prepare(
        go
          ? "UPDATE kp_records SET version=?,data=json_set(data,'$.version',CAST(? AS INTEGER)) WHERE id='R-01'"
          : "UPDATE kp_documents SET payload=json_set(payload,'$.version',CAST(? AS INTEGER)) WHERE record='R-01'",
      )
      .run(...(go ? [v, v] : [v]));
  const invoke = (options, input) => run(root, ["migrate-fields", "ticket", ...options], { input });
  const fill = (template, cells) =>
    template
      .trimEnd()
      .split(/\r?\n/)
      .map((line, i) => {
        if (!i) return line;
        const [, id, , field] = line.split(",");
        return line + (cells[id.slice(3) + "." + field] ?? "");
      })
      .join("\r\n") + "\r\n";
  const sample = {
    "R-01.title": '"hello, ""world"""',
    "R-01.active": "false",
    "R-01.units": "0",
    "R-02.rate": "-2.5",
    "R-02.priority": "high",
    "R-02.memo": '"first\nsecond"',
  };
  return { root, db, env, invoke, audit, records, setVersion, fill, sample };
};
