const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { sample, generate, service } = require("./fixtures/workflow-service.cjs");

test("workflow choices reject stale edges, unknown operators, private facts and overlapping guards", async () => {
  const { plan } = await import("../gui/web/design.mjs");
  const valid = await sample("node");
  assert.doesNotThrow(() => plan(valid));
  for (const change of [
    (p) => (p.version = 0),
    (p) => (p.rules[0].condition.field = "undeclared"),
    (p) => (p.rules[0].condition.field = "metadata"),
    (p) => (p.rules[0].condition.op = "eval"),
    (p) => (p.rules[0].condition.value = "10.02"),
    (p) => (p.rules[0].condition = { all: [] }),
    (p) => (p.rules[1].id = "positive"),
    (p) => (p.rules[1].start = "2027-02-29"),
    (p) => (p.guards[0].to = "approved"),
    (p) => (p.guards[1].rule = "unknown"),
    (p) => p.guards.push(p.guards[0]),
    (p) => (p.guards[1].permission = "*"),
    (p) => (p.guards[1].reviewers = [{ permission: "claims:legal", count: 0 }]),
    (p) => (p.guards[1].afterMinutes = -1),
    (p) => (p.migrateFrom = 1),
  ]) {
    const d = structuredClone(valid);
    change(d.modules[0].behavior.workflowPolicy);
    assert.throws(() => plan(d), change.toString());
  }
  const d = structuredClone(valid);
  d.modules[0].lockedIndexes = ["quantity"];
  assert.throws(() => plan(d), /public|protected/i);
});

test("workflow design keeps protected source rules private and requires an available voting endpoint", async () => {
  const { plan } = await import("../gui/web/design.mjs");
  const { describeBehavior, checkWiring } = require("../gui/domain-project");
  const design = await sample("node");
  const mod = design.modules[0];
  const policy = mod.behavior.workflowPolicy;
  policy.guards[1].reviewers = [{ permission: "review:legal", count: 1 }];
  mod.behavior.actions = ["find", "create"];
  assert.throws(() => plan(design), /status endpoint/i);
  delete mod.behavior.actions;
  const source = {
    ...structuredClone(mod.behavior),
    fields: Object.fromEntries(mod.fields.map((f) => [f.name, { type: f.type }])),
  };
  source.fields.cost.internal = true;
  const projected = { name: "claim", statuses: mod.statuses, fields: mod.fields };
  describeBehavior(source, projected, design);
  assert.equal(projected.behavior?.workflowPolicy, undefined);
  assert.ok(projected.lockedViews.includes("workflow"));
  const before = {
    files: new Map([
      [".kimepop/state.json", { data: Buffer.from("{}") }],
      ["src/modules/claim/use-cases/changeClaimStatus.js", { data: Buffer.from("// authored") }],
    ]),
  };
  const original = structuredClone(mod);
  delete original.behavior.workflowPolicy;
  assert.throws(
    () => checkWiring(before, { mod: original, rel: "src/modules/claim/claim.spec.js" }, mod),
    /authored/,
  );
});

test("workflow simulation evaluates grouped rules using exact arithmetic and a supplied clock", async () => {
  const { evaluateRule, evaluateTransition, deadline } = await import(
    "../templates/core/utils/workflow-policy.mjs"
  );
  const mod = (await sample("go")).modules[0];
  const policy = mod.behavior.workflowPolicy;
  const types = Object.fromEntries(mod.fields.map((f) => [f.name, f.type]));
  const at = "2026-12-18T22:00:00.000Z";
  const record = { cost: "10.01", quantity: 2, verified: true, evidence: "proof", signedRef: "signature" };
  const evaluate = (condition, facts = record) => evaluateRule({ id: "test", condition }, types, facts, at);
  assert.equal(
    evaluate({ field: "cost", calc: "multiply", withField: "quantity", op: "eq", value: "20.02" }).allowed,
    true,
  );
  assert.equal(
    evaluate({ field: "cost", op: "gt", value: "9007199254740992.01" }, { cost: "9007199254740992.02" })
      .allowed,
    true,
  );
  assert.equal(
    evaluate({ field: "cost", calc: "sum", op: "eq", value: "0.30" }, { cost: ["0.1", "0.2"] }).allowed,
    true,
  );
  assert.equal(evaluate({ not: { field: "expires", op: "beforeNow" } }).allowed, false);
  assert.equal(evaluate({ field: "expires", op: "afterNow" }, { expires: "2026-12-19" }).allowed, true);
  const guard = policy.guards[1];
  const input = {
    from: "submitted",
    to: "approved",
    record,
    now: at,
    enteredAt: at,
    actor: "reviewer",
    maker: "author",
    editor: "author",
    human: true,
    reason: "checked",
    grants: ["role:finance", "claims:approve"],
  };
  const decision = evaluateTransition(policy, types, input);
  assert.equal(decision.allowed, true);
  assert.ok(decision.trace.length >= 3);
  assert.equal(evaluateTransition(policy, types, { ...input, actor: "author" }).allowed, false);
  assert.equal(evaluateTransition(policy, types, { ...input, grants: ["*"] }).allowed, false);
  const calendar = { weekdays: [1, 2, 3, 4, 5], holidays: ["2026-12-21"] };
  assert.equal(deadline(at, 180, calendar), "2026-12-22T01:00:00.000Z");
  guard.withinMinutes = 90;
  guard.escalation = "claims:escalate";
  const late = { ...input, now: "2026-12-19T00:00:00.000Z" };
  assert.equal(evaluateTransition(policy, types, late).allowed, false);
  assert.equal(
    evaluateTransition(policy, types, { ...late, grants: [...input.grants, "claims:escalate"] }).allowed,
    true,
  );
});

const runtimes = process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"];
if (process.env.KIMEPOP_GUI_TEST_GO && process.env.KP_OPERATIONS_LIVE === "1")
  test("guarded Go modules require an upgraded core and keep authored hooks intact", async (t) => {
    const { root, run, env } = await generate(t, "go");
    const file = path.join(root, "internal/modules/claim/module_gen.go");
    const hooks = path.join(root, "internal/modules/claim/hooks.go");
    const policy = path.join(root, "internal/schema/workflow_policy.go");
    fs.appendFileSync(hooks, "\n// independent authored logic\n");
    const original = fs.readFileSync(hooks);
    assert.ok(
      fs.readFileSync(file, "utf8").includes("schema.RequireWorkflow(schema.Decode("),
      "The generated definition must require a workflow-capable core",
    );
    fs.writeFileSync(
      policy,
      fs.readFileSync(policy, "utf8").replace("func RequireWorkflow(", "func OldWorkflow("),
    );
    const compile = () =>
      execFileSync("go", ["test", "-run", "^$", "./internal/modules/claim"], {
        cwd: root,
        env,
        stdio: "pipe",
      });
    assert.throws(compile, (e) => String(e.stderr).includes("undefined: schema.RequireWorkflow"));
    run("upgrade", "--allow-dirty");
    compile();
    assert.deepEqual(fs.readFileSync(hooks), original);
  });

for (const runtime of runtimes) {
  for (const [engine, title] of [
    ["postgres", "PostgreSQL"],
    ["mysql", "MySQL"],
    ["mongodb", "MongoDB"],
  ])
    if (
      process.env.KP_OPERATIONS_LIVE === "1" &&
      (engine === "postgres" ? process.env.KP_PRIVATE_PG_BIN : process.env.KP_PRIVATE_WORKFLOW_DB === engine)
    )
      test(
        runtime + " private " + title + " commits exactly one concurrent approval and one matching audit",
        async (t) => {
          const db =
            engine === "postgres"
              ? await require("./fixtures/private-postgres.cjs")(t)
              : await require("./fixtures/workflow-database.cjs")(t, engine, runtime);
          if (engine === "postgres") {
            t.diagnostic(db.version);
            await db.sql("CREATE DATABASE kp_workflow");
          }
          const { request, grant, server } = await service(t, runtime, undefined, db);
          const row = { quantity: 1, cost: "10.01", verified: true, signedRef: "signed", evidence: "proof" };
          assert.equal((await request("maker", "POST", "", { ...row, quantity: -1 })).code, 422);
          const created = await request("maker", "POST", "", row);
          assert.equal(created.code, 201);
          const id = created.data.claimId;
          const decide = (actor, status = "approved", type) =>
            request(actor, "PATCH", "/" + id + "/status", { status, reason: "reviewed" }, grant, type);
          assert.equal((await decide("maker", "submitted")).code, 200);
          assert.equal((await decide("maker")).code, 403);
          assert.equal((await decide("machine", "approved", "service")).code, 403);
          const attempts = await Promise.all([decide("reviewer1"), decide("reviewer2")]);
          assert.equal(attempts.filter((answer) => answer.code === 200).length, 1);
          const read = await request("maker", "GET", "/" + id);
          assert.equal(read.data.status, "approved");
          assert.equal(read.data.version, 3);
          const query =
            runtime === "go"
              ? "SELECT event->>'eventName' AS action FROM kp_audit WHERE id=$1 ORDER BY action"
              : "SELECT payload::jsonb->>'action' AS action FROM kp_documents WHERE payload::jsonb->>'entityId'=$1 ORDER BY action";
          const events =
            engine === "postgres"
              ? (await db.sql(query, [id], "kp_workflow")).map((entry) => entry.action)
              : await db.audit(id);
          assert.deepEqual(events, ["CLAIM_CREATED", "CLAIM_STATUS_CHANGED", "CLAIM_STATUS_CHANGED"]);
          await server.stop();
        },
      );
  test(
    runtime + " generated SQLite decision tables accept complete rows and deny unlisted combinations",
    { skip: process.env.KP_OPERATIONS_LIVE !== "1" },
    async (t) => {
      const { request } = await service(t, runtime, (mod) => {
        mod.behavior.workflowPolicy.rules.push({
          id: "permitted",
          onWrite: true,
          condition: {
            any: [
              ["1", "true"],
              ["2", "false"],
            ].map(([quantity, verified]) => ({
              all: [
                { field: "quantity", op: "eq", value: quantity },
                { field: "verified", op: "eq", value: verified },
              ],
            })),
          },
        });
      });
      const row = { quantity: 1, cost: "10.01", verified: true };
      assert.equal((await request("maker", "POST", "", { ...row, verified: false })).code, 422);
      const first = await request("maker", "POST", "", row);
      assert.equal(first.code, 201);
      const path = "/" + first.data.claimId;
      assert.equal((await request("maker", "PATCH", path, { quantity: 2 })).code, 422);
      assert.equal((await request("maker", "GET", path)).data.version, 1);
      assert.equal((await request("maker", "PATCH", path, { quantity: 2, verified: false })).code, 200);
      assert.equal((await request("maker", "GET", path)).data.version, 2);
    },
  );

  test(runtime + " generated HTTP uses a single rounding step for basis points",
    {skip:process.env.KP_OPERATIONS_LIVE!=="1"},async t=>{
      const {field}=await import("../gui/web/design.mjs");
      const {request}=await service(t,runtime,mod=>{
        mod.fields.push(field("workers","integer",true),{...field("share","decimal"),arg:"10,2"});
        mod.behavior.computed={share:{op:"basisPoints",args:["quantity","workers"],version:1,rounding:"halfEven"}};
      });
      const post=(quantity,workers)=>request("maker","POST","",{cost:"10.01",quantity,workers});
      const response=await post(17,40);
      assert.equal(response.code,201);
      assert.equal(response.data.share,"4250.00");
      assert.equal((await post(1,6)).data.share,"1666.67");
      // Invalid operands are input validation errors in both runtimes.
      assert.equal((await post(1,0)).code,400);
      const rows=await request("maker","GET","");
      assert.equal(rows.code,200);
      assert.deepEqual(rows.data.map(r=>r.share).sort(),["1666.67","4250.00"]);
    });

  test(runtime + " generated HTTP decisions respect explicit deny and typed matches",
    { skip: process.env.KP_OPERATIONS_LIVE !== "1" }, async (t) => {
      const { request } = await service(t, runtime, (mod) => {
        mod.behavior.workflowPolicy.rules.push({
          id:"amount", onWrite:true, match:"unique", outcomes:["deny","allow"],
          condition:{any:["10.01","10.02"].map(value=>({all:[{field:"cost",op:"eq",value}]}))},
        });
      });
      for (const [cost,expected] of [["10.01",422],["10.02",201],["10.03",422]]) {
        assert.equal((await request("maker","POST","",{cost,quantity:1})).code,expected);
      }
    });

  test(runtime + " workflow source review preserves the guard and requires a new revision", async (t) => {
    const { workspace, design, run } = await generate(t, runtime);
    const read = workspace.read();
    const policy = read.design.modules[0].behavior.workflowPolicy;
    assert.deepEqual(policy, design.modules[0].behavior.workflowPolicy);
    policy.guards[1].required = ["verified"];
    await assert.rejects(workspace.review(read.revision, read.design), /version/i);
    policy.version++;
    const preview = await workspace.review(read.revision, read.design);
    assert.ok(preview.files.length);
    assert.equal(workspace.read().design.modules[0].behavior.workflowPolicy.version, 1);
    workspace.apply(preview.id);
    run("generate");
    const saved = workspace.read();
    assert.deepEqual(saved.design.modules[0].behavior.workflowPolicy, policy);
    delete saved.design.modules[0].behavior.workflowPolicy;
    await assert.rejects(workspace.review(saved.revision, saved.design), /workflow/i);
  });

  test(
    runtime + " generated SQLite service refuses bypasses and commits only independent eligible transitions",
    { skip: process.env.KP_OPERATIONS_LIVE !== "1" },
    async (t) => {
      const { request, grant } = await service(t, runtime);
      const row = { cost: "10.00", quantity: 0, signedRef: "test-reference", verified: true };
      assert.equal((await request("maker", "POST", "", row)).code, 422);
      row.quantity = 1;
      const first = await request("maker", "POST", "", row);
      assert.equal(first.code, 201);
      const pathID = "/" + first.data.claimId;
      const status = (who, name, permissions = grant, reason = "checked") =>
        request(who, "PATCH", pathID + "/status", { status: name, reason }, permissions);
      const read = async () => (await request("maker", "GET", pathID)).data;
      assert.equal((await status("maker", "submitted")).code, 422);
      assert.equal((await read()).version, 1);
      assert.equal((await request("maker", "PATCH", pathID, { evidence: "proof-1" })).code, 200);
      assert.equal((await status("maker", "submitted")).code, 200);
      assert.equal((await status("other", "approved")).code, 422);
      assert.equal((await request("maker", "PATCH", pathID, { cost: "10.01" })).code, 200);
      assert.equal((await status("maker", "approved")).code, 403);
      assert.equal((await status("other", "approved", ["claim:*", "claims:approve"])).code, 403);
      assert.equal((await status("other", "approved", ["claim:*", "role:finance"])).code, 403);
      assert.equal((await status("other", "approved", grant, "")).code, 422);
      assert.equal(
        (
          await request(
            "machine",
            "PATCH",
            pathID + "/status",
            { status: "approved", reason: "checked" },
            grant,
            "service",
          )
        ).code,
        403,
      );
      const before = await read();
      assert.equal(before.status, "submitted");
      const outcomes = await Promise.all([status("first", "approved"), status("second", "approved")]);
      assert.equal(outcomes.filter((result) => result.code === 200).length, 1);
      const after = await read();
      assert.equal(after.version, before.version + 1);
      assert.equal(after.status, "approved");
      assert.equal((await status("other", "submitted")).code, 422);
      assert.equal((await read()).version, after.version);
    },
  );

  test(
    runtime +
      " generated SQLite workflow preserves review quorums across restarts and explicit policy migration",
    { skip: process.env.KP_OPERATIONS_LIVE !== "1" },
    async (t) => {
      const { request, grant, workspace, server, run, env } = await service(t, runtime, (mod) => {
        mod.behavior.workflowPolicy.guards[1].reviewers = [
          { permission: "review:legal", count: 1 },
          { permission: "review:audit", count: 1 },
        ];
      });
      const submit = async () => {
        const row = { cost: "10.01", quantity: 1, evidence: "proof", signedRef: "ref", verified: true };
        const created = await request("maker", "POST", "", row);
        assert.equal(created.code, 201);
        const id = "/" + created.data.claimId;
        assert.equal((await request("maker", "PATCH", id + "/status", { status: "submitted" })).code, 200);
        return id;
      };
      const read = async (id) => (await request("maker", "GET", id)).data;
      const vote = (id, reviewer, group, reason = "checked") =>
        request(reviewer, "PATCH", id + "/status", { status: "approved", reason }, [...grant, group]);
      const id = await submit();
      const audit = () => {
        const { DatabaseSync } = require("node:sqlite");
        const db = new DatabaseSync(env.DATABASE_URL, { readOnly: true });
        try {
          const sql =
            runtime === "go"
              ? "SELECT json_extract(event,'$.eventName') AS event FROM kp_audit WHERE id=? ORDER BY rowid"
              : "SELECT json_extract(payload,'$.action') AS event FROM kp_documents WHERE json_extract(payload,'$.entityId')=? ORDER BY rowid";
          return db
            .prepare(sql)
            .all(id.slice(1))
            .map((row) => row.event);
        } finally {
          db.close();
        }
      };
      assert.equal((await vote(id, "maker", "review:legal")).code, 403);
      assert.equal((await vote(id, "second", "review:audit")).code, 403);
      assert.equal((await vote(id, "first", "review:legal")).code, 200);
      const partial = await read(id);
      assert.equal(partial.status, "submitted");
      assert.equal(partial.version, 3);
      assert.deepEqual(audit(), ["CLAIM_CREATED", "CLAIM_STATUS_CHANGED", "CLAIM_WORKFLOW_REVIEWED"]);
      assert.equal((await vote(id, "first", "review:audit")).code, 403);
      assert.equal((await request("maker", "PATCH", id, { quantity: 2 })).code, 409);
      assert.equal((await vote(id, "second", "review:audit", "")).code, 422);
      assert.equal((await vote(id, "second", "review:audit")).code, 200);
      assert.equal((await read(id)).status, "approved");
      assert.equal((await read(id)).version, 4);
      const other = await submit();
      assert.equal((await vote(other, "first", "review:legal")).code, 200);

      await server.stop();
      const saved = workspace.read();
      const policy = saved.design.modules[0].behavior.workflowPolicy;
      policy.version = 2;
      policy.migrateFrom = 1;
      policy.guards[1].parallel = true;
      const proposal = await workspace.review(saved.revision, saved.design);
      workspace.apply(proposal.id);
      run("generate");
      await server.start(saved.design, "version2", new AbortController().signal, []);
      assert.equal((await vote(other, "second", "review:audit")).code, 409);
      assert.equal((await read(other)).version, 3);
      assert.equal((await request("maker", "PATCH", id, { quantity: 2 })).code, 409);
      assert.equal((await vote(id, "officer", "review:audit")).code, 403);
      assert.equal((await vote(id, "maker", "workflow:migrate")).code, 403);
      assert.equal((await vote(id, "officer", "workflow:migrate", "reviewed")).code, 200);
      assert.equal((await read(id)).status, "approved");
      assert.equal((await read(id)).version, 5);
      assert.deepEqual(audit(), [
        "CLAIM_CREATED",
        "CLAIM_STATUS_CHANGED",
        "CLAIM_WORKFLOW_REVIEWED",
        "CLAIM_STATUS_CHANGED",
        "CLAIM_WORKFLOW_MIGRATED",
      ]);
      const fresh = await submit();
      assert.equal((await vote(fresh, "second", "review:audit")).code, 200);
      assert.equal((await read(fresh)).status, "submitted");
      assert.equal((await vote(fresh, "first", "review:legal")).code, 200);
      assert.equal((await read(fresh)).status, "approved");
    },
  );

  test(
    runtime + " generated SQLite actions and computed fields enforce fresh transition reasons",
    { skip: process.env.KP_OPERATIONS_LIVE !== "1" },
    async (t) => {
      const { field } = await import("../gui/web/design.mjs");
      const { request, grant } = await service(t, runtime, (mod) => {
        mod.fields.push({ ...field("total", "decimal"), arg: "22,2" }, field("memo", "string"));
        mod.behavior.computed = {
          total: { op: "multiply", args: ["quantity", "cost"], rounding: "exact", version: 1 },
        };
        mod.behavior.customActions = {
          submit: {
            from: ["draft"],
            to: ["submitted"],
            method: "PATCH",
            path: "submit",
            event: "SUBMITTED",
            permission: "claim:submit",
            input: { reason: { type: "string", required: true } },
            set: { memo: "input.reason" },
          },
        };
        const guard = mod.behavior.workflowPolicy.guards[0];
        guard.permission = "claims:review";
        guard.reason = true;
      });
      const row = { cost: "10.01", quantity: 2, signedRef: "ref", verified: true };
      const created = await request("maker", "POST", "", row);
      assert.equal(created.code, 201);
      const id = "/" + created.data.claimId;
      const read = async () => (await request("maker", "GET", id)).data;
      const submit = (reason = "checked", permissions = ["claim:*", "claims:review"]) =>
        request("maker", "PATCH", id + "/submit", { reason }, permissions);
      assert.equal((await submit("reviewed", ["claim:*"])).code, 403);
      assert.equal((await submit()).code, 422);
      assert.equal((await request("maker", "PATCH", id, { evidence: "proof" })).code, 200);
      assert.ok(
        (
          await request("maker", "PATCH", id + "/status", { status: "submitted", reason: "checked" }, [
            "claim:*",
            "claims:review",
          ])
        ).code >= 400,
      );
      assert.equal((await read()).version, 2);
      assert.equal((await submit()).code, 200);
      assert.equal((await read()).status, "submitted");
      assert.equal(String((await read()).total), "20.02");
      assert.equal(
        (await request("other", "PATCH", id + "/status", { status: "approved" }, grant)).code,
        422,
      );
      assert.equal(
        (await request("other", "PATCH", id + "/status", { status: "approved", reason: "valid" }, grant))
          .code,
        200,
      );
      assert.equal((await read()).version, 4);
      assert.equal((await read()).status, "approved");
    },
  );
}

test("typed decision tables reject ambiguity and retain explicit denials", async()=>{
 const {plan}=await import("../gui/web/design.mjs");
 const {evaluateRule}=await import("../templates/core/utils/workflow-policy.mjs");
 const d=await sample("go"),p=d.modules[0].behavior.workflowPolicy;
 const r={id:"test",match:"unique",outcomes:["deny","allow"],condition:{any:["1","2"].map(value=>({all:[{field:"cost",op:"eq",value}]}))}};
 p.rules.push(r);plan(d);
 const check=facts=>evaluateRule(r,{cost:"decimal"},facts,"2026-01-02T00:00:00Z").allowed;
 assert.equal(check({cost:"1.00"}),false);
 assert.equal(check({cost:"2"}),true);
 assert.equal(check({cost:"3"}),false);
 r.condition.any[1].all[0].value="01.000";
 assert.throws(()=>plan(d),/same values|duplicate|ambiguous/i);
 delete r.match;delete r.outcomes;
 for(const op of ["absent","null"]){
 r.condition={field:"cost",op};plan(d);
 assert.equal(check({cost:null}),op==="null");assert.equal(check({}),op==="absent");
 }
});
