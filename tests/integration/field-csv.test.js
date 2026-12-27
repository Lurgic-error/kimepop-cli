const test = require("node:test"),
  assert = require("node:assert/strict");
const fixture = require("../field-csv-fixture.cjs");
const { createRequire } = require("node:module");
const fromTemp = createRequire(require("node:path").join(require("node:os").tmpdir(), "kp-csv.cjs"));
const available = (name) => {
  try {
    fromTemp.resolve(name);
    return true;
  } catch {
    return false;
  }
};
for (const go of process.env.KIMEPOP_GO ? [false, true] : [false]) {
  const deps = go ? ["better-sqlite3"] : ["better-sqlite3", "knex", "mingo", "dotenv", "mongoose"];
  test(
    (go ? "Go" : "Node") +
      " imports versioned CSV corrections and atomically rejects unauthorized or stale changes",
    { skip: !deps.every(available) && "Set NODE_PATH to an installed SQLite scaffold's node_modules" },
    (t) => {
      const { invoke, records, audit, setVersion, fill, sample, db } = fixture(t, go);
      const template = invoke(["--csv-template"]);
      assert.match(template, /^module,id,version,field,type,scope,value\r?\n/);
      assert.match(template, /ticket,id:R-01,1,title,string,row-[a-f0-9]+,/);
      assert.doesNotMatch(
        template,
        /R-03|privateCode|never-export|archived title|valid title|old|untouched|R-02,1,title/,
      );
      const csv = fill(template, sample);
      const preview = (input, ...more) => JSON.parse(invoke(["--json", "--csv", "-", ...more], input));
      const plan = preview(csv);
      assert.equal(plan.rows.length, 6);
      assert.equal(plan.changes, 2);
      assert.equal(plan.skipped, 1);
      assert.equal(plan.approval.length, 64);
      assert.doesNotMatch(JSON.stringify(plan), /never-export|valid title|old|untouched|R-03/);
      assert.equal(audit(), 0);
      const original = records();
      const first = csv.split("\r\n")[1];
      for (const bad of [
        template,
        csv.replace("module,id", "module,dbid"),
        csv + first + "\n",
        csv.replace("id:R-01", "id:R-02"),
        csv.replace("id:R-01", "id:R-03"),
        csv.replace("id:R-01", ""),
        csv.replace(",1,", ",2,"),
        csv.replace("ticket,", "other,"),
        csv.replace("title,string", "privateCode,string"),
        csv.replace("false", "FALSE"),
        csv.replace(",0\r\n", ",9007199254740992\r\n"),
        csv.replace("high", "=cmd()"),
        csv + "\x00",
        csv.replace('"first', '"first"oops'),
      ]) {
        assert.notEqual(bad, csv);
        assert.throws(() => preview(bad), /CSV/i);
      }
      assert.throws(() => invoke(["--csv-template", "--approve", plan.approval]));
      assert.throws(() => invoke(["--csv", "-", "--values", "-"], csv));
      assert.equal(preview(fill(template, { "R-01.title": "valid title" })).approval, "");
      assert.equal(preview(fill(template, { "R-02.priority": "unknown" })).approval, "");
      assert.throws(() => preview(csv.replace("-2.5", "3"), "--approve", plan.approval));
      setVersion(2);
      assert.throws(() => preview(csv, "--approve", plan.approval));
      setVersion(1);
      const table = go ? "kp_audit" : "kp_documents";
      db.exec(
        "CREATE TRIGGER fail_csv BEFORE INSERT ON " +
          table +
          " WHEN " +
          (go
            ? "new.id='R-02'"
            : "new.collection='auditLog' AND json_extract(new.payload,'$.entityId')='R-02'") +
          " BEGIN SELECT RAISE(ABORT,'no audit'); END",
      );
      assert.throws(() => preview(csv, "--approve", plan.approval));
      assert.deepEqual(records(), original);
      assert.equal(audit(), 0);
      db.exec("DROP TRIGGER fail_csv");
      assert.equal(preview(csv, "--approve", plan.approval).applied, 2);
      const [one, two, archived] = records();
      assert.deepEqual(one, {
        ...original[0],
        version: 2,
        title: 'hello, "world"',
        units: 0,
        active: false,
        lastModifiedAt: one.lastModifiedAt,
        lastModifiedBy: { userId: "tester" },
      });
      assert.deepEqual(two, {
        ...original[1],
        version: 2,
        rate: -2.5,
        priority: "high",
        memo: "first\nsecond",
        lastModifiedAt: two.lastModifiedAt,
        lastModifiedBy: { userId: "tester" },
      });
      assert.deepEqual(archived, original[2]);
      assert.equal(audit(), 2);
      assert.throws(() => preview(csv, "--approve", plan.approval));
      assert.equal(audit(), 2);
    },
  );
}
