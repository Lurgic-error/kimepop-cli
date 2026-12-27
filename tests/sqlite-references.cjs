const test = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("./fixtures/sqlite-references.cjs");
test(
  "Node SQLite foreign keys verify existing rows and enforce checked same-service references",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
    timeout: 240000,
  },
  (t) => {
    const { run, env, call, db, keys, add } = fixture(t);
    const plan = () => JSON.parse(call("references", "plan", "crmSurvey"));
    const apply = (token) => JSON.parse(call("references", "apply", "crmSurvey", "--approve", token));
    const first = plan();
    assert.equal(first.create.length, 1);
    assert.equal(first.create[0].field, "recordId");
    assert.equal(first.create[0].to, "crmRecord");
    assert.ok(!JSON.stringify(first).includes("private-test-label"));
    assert.equal(keys().length, 0);
    assert.throws(
      () =>
        run(["references", "apply", "crmSurvey", "--approve", first.approval], {
          env: { ...env, KIMEPOP_MIGRATION_ACTOR: "" },
        }),
      /actor/i,
    );
    add("crmSurvey", "c", { recordId: "missing" });
    assert.throws(() => apply(first.approval), /changed|orphan/i);
    assert.equal(keys().length, 0);
    const blocked = plan();
    assert.ok(blocked.issues.length && !blocked.approval);
    db.exec("DELETE FROM kp_documents WHERE record='c'");
    add("crmSurvey", "d", {});
    assert.throws(() => apply(first.approval), /changed/);
    const next = plan();
    assert.ok(apply(next.approval).applied);
    assert.equal(keys().length, 1);
    assert.throws(() => add("crmSurvey", "orphan", { recordId: "missing" }), /FOREIGN KEY/);
    assert.throws(() => db.exec("DELETE FROM kp_documents WHERE record='a'"), /FOREIGN KEY/);
    assert.throws(
      () =>
        db.exec("UPDATE kp_documents SET payload=json_set(payload,'$.recordId','missing') WHERE record='b'"),
      /FOREIGN KEY/,
    );
    assert.throws(
      () =>
        db.exec(
          "UPDATE kp_documents SET payload=json_set(payload,'$.crmRecordId','missing') WHERE record='a'",
        ),
      /FOREIGN KEY/,
    );
    db.exec("UPDATE kp_documents SET payload=json_set(payload,'$.score',4) WHERE record='a'");
    add("crmSurvey", "e", { recordId: "a" });
    add("crmSurvey", "f", { recordId: null });
    call("generate");
    const last = plan();
    assert.equal(last.active.length, 1);
    assert.equal(last.create.length, 0);
    assert.equal(last.approval, undefined);
    assert.throws(() => apply(next.approval));
    assert.equal(keys().length, 1);
  },
);

test(
  "Generated Node service retains its managed SQLite key through CLI regeneration, restart and record updates",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
    timeout: 240000,
  },
  async (t) => {
    const fs = require("node:fs"),
      path = require("node:path");
    const { root, env, run, workspace } = await require("./fixtures/workflow-service.cjs").generate(
      t,
      "node",
      (m) => {
        m.fields = [{ name: "title", type: "string", required: true, array: false, arg: "" }];
        m.statuses = [];
        delete m.behavior;
      },
    );
    t.after(() => workspace.console.close());
    run("m", "detail", "-f", "title:string!,claimId:ref(claim)!");
    run("migrate", "create", "baseline");
    run("migrate", "apply");
    const stateDir = path.join(path.dirname(root), "runtime");
    fs.mkdirSync(stateDir);
    const server = require("../gui/operation-runtime").runtime(
      { root, stateDir, env: () => env },
      () => {},
      () => {},
    );
    t.after(() => server.stop());
    const start = () => server.start(workspace.read().design, "test", new AbortController().signal, []);
    const call = async (method, resource, body, permissions = ["claim:*", "detail:*"]) => {
      const token = require("jsonwebtoken").sign({ userId: "tester", permissions }, env.JWT_SECRET, {
        expiresIn: "2m",
      });
      const response = await fetch(server.origin() + "/api/v1/" + resource, {
        method,
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          connection: "close",
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await response.json();
      return { code: response.status, data: data.data };
    };
    await start();
    const owner = await call("POST", "claims", { title: "before" });
    assert.equal(owner.code, 201);
    const claimId = owner.data.claimId;
    const original = await call("POST", "details", { claimId, title: "first" });
    assert.equal(original.code, 201);
    await server.stop();
    env.KIMEPOP_MIGRATION_ACTOR = "operator";
    const plan = JSON.parse(run("references", "plan", "detail"));
    assert.equal(plan.records, 1);
    assert.ok(plan.approval);
    run("references", "apply", "detail", "--approve", plan.approval);
    run("generate");
    run("generate");
    run("migrate", "verify");
    await start();
    assert.equal((await call("GET", "details/" + original.data.detailId)).data.claimId, claimId);
    assert.equal((await call("GET", "details/" + original.data.detailId, undefined, [])).code, 403);
    const another = await call("POST", "details", { claimId, title: "after" });
    assert.equal(another.code, 201);
    const bad = await call("POST", "details", { claimId: "absent", title: "invalid" });
    assert.ok(
      [400, 404, 422].includes(bad.code),
      "application should reject invalid parent, got " + bad.code,
    );
    assert.equal((await call("GET", "details")).data.length, 2);
    await server.stop();
    const db = new (require("node:sqlite").DatabaseSync)(env.DATABASE_URL);
    try {
      assert.equal(db.prepare("PRAGMA foreign_key_list(kp_documents)").all().length, 1);
      assert.throws(() => db.exec("DELETE FROM kp_documents WHERE collection='claim'"), /FOREIGN KEY/);
    } finally {
      db.close();
    }
  },
);

test(
  "SQLite key review rejects tenant-bearing source modules and leaves the database unchanged",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
    timeout: 120000,
  },
  (t) => {
    const { call, keys } = fixture(t);
    call("m", "parcel", "-f", "tenantId:string!,recordId:ref(crmRecord)!");
    assert.throws(() => call("references", "plan", "parcel"), /public business module/);
    assert.equal(keys().length, 0);
  },
);
