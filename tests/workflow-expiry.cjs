const test = require("node:test");
const assert = require("node:assert/strict");
const { sample, service, generate } = require("./fixtures/workflow-service.cjs");
const { normalizeSpec } = require("../utils/spec");
const { setup, actor, grants, issue, gateway } = require("./fixtures/expiry-gateway.cjs");
const { audit, privateDatabase, requested } = require("./fixtures/workflow-audit.cjs");
const { execFile } = require("node:child_process");
const exec = require("node:util").promisify(execFile);
const path = require("node:path");
const normalize = m => normalizeSpec({
  name: m.name, statuses: m.statuses, fields: { quantity: m.fields[0] }, ...m.behavior,
});
test("A timed expiry accepts only one independent non-decision path and a finite waiting period", async () => {
  const { commands, plan } = await import("../gui/web/design.mjs");
  for (const runtime of ["node", "go"]) {
    const baseline = await sample(runtime);
    const m = baseline.modules[0];
    setup(m);
    const call = commands(plan(baseline)).find(c => c.includes("--module-options"));
    assert.equal(JSON.parse(call[call.indexOf("--module-options") + 1]).schedule.expireFrom, "open");
    assert.equal(normalize(m).schedule.expireFrom, "open");
    const other = structuredClone(m);
    other.name = "coupon";
    other.behavior.workflowPolicy.guards[0].permission = "coupon:expire";
    assert.throws(() => plan({...baseline,modules:[m,other]}),/one expiry/i);
    delete other.behavior.schedule.expireFrom;
    plan({...baseline,modules:[m,other]});
    other.behavior.schedule.notification = {team:"service",template:"overdue"};
    assert.throws(() => plan({...baseline,modules:[m,other]}),/notification/i);
    assert.throws(() => plan({...baseline,iam:"standalone"}),/expiry/i);
    assert.throws(() => plan({...baseline,iam:"embedded",modules:[{...m,service:"consumer"}]}),/expiry/i);
    plan({...baseline,iam:"embedded"});
    const invalid = [
      ...[null, "", "approved", {}, "expired", true].map(x => b => b.schedule.expireFrom = x),
      b => b.schedule.notification = { team: "owners", template: "overdue" },
      b => b.workflowPolicy.migrateFrom = 0,
      b => b.transitions.expired = ["open"],
      b => b.initialStatus = "expired",
      b => b.actions = ["create", "find"],
      b => b.permissions = { changeStatus: "claim:read" },
      b => b.recordScope = "creator",
      (b, f) => f[0].internal = true,
      (b, f) => f[0].type = "password",
      ...[
        { reason: true }, { role: "supervisor" }, { independent: true }, { permission: "claim:read" },
        { escalation: "claim:late" }, { afterMinutes: undefined }, { withinMinutes: 5 }, { required: ["quantity"] },
        { decision: "approve" }, { reviewers: [{ permission: "claim:approve" }] },
      ].map(patch => b => Object.assign(b.workflowPolicy.guards[0], patch)),
    ];
    for (const change of invalid) {
      const copy = structuredClone(baseline);
      const item = copy.modules[0];
      change(item.behavior, item.fields);
      assert.throws(() => plan(copy), Error, "design accepts " + String(change));
      assert.throws(() => normalize(item), Error, "CLI accepts " + String(change));
    }
  }
});

test("Private expiry authority follows one service, source, connection and consent only", async t => {
  const fs = require("node:fs");
  const { createHash, randomBytes } = require("node:crypto");
  const controls = require("../gui/operation-deadlines");
  const profiles = require("../gui/deadline-profile");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(),"kp-expiry-operator-"));
  const root = path.join(dir,"service"), privateDir = path.join(dir,"operator");
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(root);
  fs.mkdirSync(privateDir,{mode:0o700});
  const filename = path.join(root,"demo.db");
  const env = { JWT_SECRET:randomBytes(48).toString("hex"), AUTH_MODE:"jwt", DB_DRIVER:"sqlite",DATABASE_URL:filename };
  fs.writeFileSync(filename, "");
  const previous = process.env.KIMEPOP_GUI_DEADLINE_DIR;
  process.env.KIMEPOP_GUI_DEADLINE_DIR = privateDir;
  t.after(() => {
    if (previous === undefined) delete process.env.KIMEPOP_GUI_DEADLINE_DIR;
    else process.env.KIMEPOP_GUI_DEADLINE_DIR = previous;
  });
  const design = await sample("node");
  setup(design.modules[0]);
  let revision = "baseline";
  const ctx = {
    root, read:() => ({design,revision,ready:true}),env:()=>env,
    settings:{snapshot:()=>({active:"local",profiles:[{id:"local",name:"Demo",driver:"sqlite"}]})},
  };
  const data = {version:1,runs:[]};
  const read = () => controls.preview(ctx,data);
  const blank = read();
  assert.equal(blank.expiry?.configured,false);
  assert.equal(blank.checks[0].expireFrom,"open");
  const service = createHash("sha256").update(fs.realpathSync(root)).digest("hex");
  const variable = "KIMEPOP_GUI_EXPIRY_TOKEN_" + service.toUpperCase();
  const {settings} = await gateway(t,dir,null,env);
  const {KIMEPOP_EXPIRY_TOKEN:token,...environment} = settings;
  const host = {[variable]:token};
  const install = profile => fs.writeFileSync(path.join(privateDir,service + ".json"),
    JSON.stringify({...blank.expiry.template,environment:profile}),{mode:0o600});
  install(environment);
  assert.equal(read().expiry.configured,false);
  profiles.capture(host);
  assert.equal(Object.hasOwn(host,variable),false);
  install(settings);
  assert.equal(read().expiry.configured,false,"No credential in the profile");
  install({...environment,KIMEPOP_EXPIRY_URL:"https://example.invalid/api/v1/different"});
  assert.equal(read().expiry.configured,false);
  install(environment);
  const ready = read();
  assert.equal(ready.expiry.configured,true);
  assert.ok(!JSON.stringify(ready).includes(token));
  const runtime = require("../gui/operation-runtime").runtimeEnvironment({ ...settings, [variable]:token });
  assert.deepEqual(Object.keys(runtime),[]);
  const make = (plan,control) => ({
    version:1,revision,prepared:true,confirmed:true,control,review:plan.review,binding:plan.binding,
  });
  const command = make(ready,"activate");
  controls.preflight(ctx,data,command);
  data.deadlineStatus = {at:1,binding:ready.binding,queue:[{id:actor,status:"waiting",next:"2024-01-01T00:00:00Z"}]};
  const plan = read(), worker = controls.automation(ctx,data);
  const automation = {...make(plan,"run-once"),enabled:true};
  worker.check(automation);
  worker.update(automation,{});
  const pending = worker.next();
  assert.ok(worker.authorized(pending));
  profiles.capture({[variable]:issue(env,{jti:"replaced"})});
  assert.equal(worker.authorized(pending),false);
  assert.equal(worker.active(),false);
  assert.throws(()=>controls.preflight(ctx,data,automation),/Confirm/);
  assert.throws(()=>profiles.environment(command,ctx,ready,dir));
  delete env.JWT_SECRET;
  env.AUTH_MODE = "dev";
  assert.equal(read().expiry.configured,false);
  revision = "changed source";
  env.AUTH_MODE = "jwt";
  assert.equal(read().expiry.configured,false);
});

for (const runtime of ["node", "go"]) {
  const go = runtime === "go";
  const driver = requested || "sqlite";
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || go && !process.env.KIMEPOP_GUI_TEST_GO || driver === "mysql" || driver === "mongodb";
  test(runtime + " existing source rejects a stale expiry helper until reviewed upgrade, preserving authored policy", {
    skip:skip || !!requested,timeout:180000,
  },async t => {
    const fs = require("node:fs");
    const {run,root,env,workspace} = await generate(t,runtime,m => {
      setup(m);
      delete m.behavior.schedule;
    });
    const original = workspace.read();
    const mod = original.design.modules.find(m => m.name === "claim");
    const timer = structuredClone(mod);
    setup(timer);
    mod.behavior.schedule = timer.behavior.schedule;
    const source = await workspace.review(original.revision,original.design);
    assert.ok(source.files.some(f => /\/claim\/claim\.spec\.(js|json)$/.test(f.path)));
    workspace.apply(source.id);
    const canRun = () => workspace.read({deadlineAccess:true}).ready;
    assert.equal(canRun(),true);
    const hook = path.join(root,go?"internal/modules/claim/hooks.go":"src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(hook,"\n// Preserve the local expiry extension.\n");
    const authored = fs.readFileSync(hook);
    const file = path.join(root,go?"internal/application/workflow_policy.go":"src/core/builders/buildMakeRepository.js");
    const prior = fs.readFileSync(file,"utf8");
    const marker = go?"a.permitsExpiry(":"checkExpiry(";
    assert.ok(prior.includes(marker));
    const stale = prior.replaceAll(marker,"previousGuard(");
    fs.writeFileSync(file,stale);
    const project = workspace.read();
    assert.equal(canRun(),false);
    assert.throws(() => run("generate"),e=>/upgrade/i.test(String(e.stderr)));
    const stateDir = path.join(path.dirname(root),"stale");
    fs.mkdirSync(stateDir);
    const server = require("../gui/operation-runtime").runtime({root,stateDir,env:()=>env},()=>{},()=>{});
    t.after(()=>server.stop());
    await assert.rejects(server.start(project.design,project.revision,new AbortController().signal,[]),
      /upgrade.*expiry/i);
    await assert.rejects(workspace.review(project.revision,project.design),/upgrade/i);
    const preview = await workspace.review(project.revision,project.design,"upgrade");
    assert.equal(fs.readFileSync(file,"utf8"),stale);
    assert.ok(preview.files.some(x=>x.path===path.relative(root,file)));
    workspace.apply(preview.id);
    run("generate");
    assert.equal(fs.readFileSync(file,"utf8"),prior);
    assert.deepEqual(fs.readFileSync(hook),authored);
    assert.equal(canRun(),true);
    if (go) await exec("go",["build","-o",require("node:os").devNull,"./cmd/deadlines","."],{cwd:root,env});
    else await exec(process.execPath,["--check","src/core/jobs/expiry.js"],{cwd:root,env});
  });
  for (const mode of ["reconcile","cancel","timeout"]) {
    test(runtime + " " + driver + " expiry HTTP " + mode, { skip, timeout: 240000 }, async t => {
      const postgres = await privateDatabase(t, requested, runtime);
      const { root, env, server, request, workspace } = await service(t, runtime, setup, postgres);
      assert.equal(workspace.read().design.modules.find(m => m.name === "claim").behavior.schedule.expireFrom, "open");
      assert.equal(workspace.read({ deadlineAccess: true }).ready, true);
      const ids = [];
      for (const quantity of [1,2,3,4]) {
        const created = await request("maker", "POST", "", { quantity });
        assert.equal(created.code, 201);
        ids.push(created.data.claimId);
      }
      let sqlite;
      if (!postgres) sqlite = require("better-sqlite3")(env.DATABASE_URL);
      t.after(() => sqlite?.close());
      const sql = async (text, values = []) => {
        if (postgres) return postgres.sql(text, values, "kp_workflow");
        const st = sqlite.prepare(text);
        return st.reader ? st.all(...values) : st.run(...values);
      };
      const table = go ? "kp_records" : "kp_documents", data = go ? "data" : "payload";
      const column = go ? "module" : "collection", key = go ? "id" : "record";
      const rows = await sql("SELECT " + key + " AS key_id, CAST(" + data + " AS TEXT) AS value FROM " +
        table + " WHERE " + column + "='claim'");
      assert.equal(rows.length, 4);
      for (const row of rows) {
        // Simulate elapsed time on isolated records. One eligible, one fresh,
        // one missed and one on a prior workflow fingerprint.
        const value = JSON.parse(row.value);
        if (value.quantity === 2) continue;
        value.metadata.workflow.enteredAt = new Date(Date.now() - (value.quantity === 3 ? 75 : 15) * 60000).toISOString();
        if (value.quantity === 4) value.metadata.workflow.fingerprint = "0".repeat(64);
        await sql("UPDATE " + table + " SET " + data + "=" + (postgres ? "$1" : "?") + " WHERE " + column +
          "='claim' AND " + key + "=" + (postgres ? "$2" : "?"), [JSON.stringify(value), row.key_id]);
      }
      const folder = path.dirname(root);
      const proxy = await gateway(t, folder, server, env);
      const bin = go ? path.join(folder, "deadline-check") : process.execPath;
      if (go) await exec("go", ["build", "-ldflags=-s -w", "-o", bin, "./cmd/deadlines"], { cwd: root, env });
      const worker = async (action, settings = proxy.settings) => {
        const args = [...(go ? [] : ["src/core/jobs/deadlines.js"]), action];
        if (["cancel","retry"].includes(action)) args.push(actor);
        const { stdout } = await exec(bin, args, { cwd: root, env: { ...env, ...settings }, timeout: 25000 });
        assert.ok(!ids.some(id => stdout.includes(id)));
        assert.doesNotMatch(stdout, /Bearer|eyJ|127\.0\.0|private-/);
        return stdout.trim() ? JSON.parse(stdout) : null;
      };
      const state = async () => (await worker("status", {}))[actor]?.Status;
      const failed = error => {
        assert.match(String(error.stderr), /^Deadline check failed\./);
        assert.doesNotMatch(String(error.stderr), /Bearer|eyJ|127\.0\.0|private-|AUTH_|DATABASE_URL/);
        return true;
      };
      assert.equal(await state(), undefined);
      const change = (id, grants, type) => request(id, "PATCH", "/" + ids[0] + "/status",
        { status: "expired", reason: "Scheduled expiry", version: 1 }, grants, type);
      assert.equal((await change("human", grants)).code, 403);
      assert.equal((await change(actor, grants, "service")).code, 403);
      assert.equal((await change(actor, ["*"], "service")).code, 403);
      await assert.rejects(worker("activate", {}), failed);
      await assert.rejects(worker("activate", { ...proxy.settings, KIMEPOP_EXPIRY_TOKEN:issue(env, { permissions:["*"] }) }), failed);
      await assert.rejects(worker("activate", { ...proxy.settings, KIMEPOP_EXPIRY_URL:"http://127.0.0.1:1/api/v1/claims" }), failed);
      assert.equal(await state(), undefined);
      await worker("activate");
      assert.equal(await state(), "waiting");
      assert.equal(proxy.received.length, 0);
      const attempts = [];
      proxy.intercept(async send => {
        if (mode === "cancel") await worker("cancel", {});
        if (mode === "timeout") {
          const jobs = go ? "kp_job_queue" : "kp_documents", body = go ? "body" : "payload";
          const filter = go ? "tenant='workflow-checks'" : "collection='_deadline_checks' AND record='workflow-checks'";
          const row = (await sql("SELECT " + body + " AS payload FROM " + jobs + " WHERE " + filter))[0];
          const queue = JSON.parse(row.payload);
          queue[actor].Until = "2020-01-01T00:00:00Z";
          await sql("UPDATE " + jobs + " SET " + body + "=" + (postgres ? "$1" : "?") + " WHERE " + filter, [JSON.stringify(queue)]);
        }
        if (mode !== "reconcile") {
          const code = await send();
          attempts.push(code);
          return code;
        }
        for (const identity of [{ principalType: "human" }, { userId:"different" }, { permissions:["*"] },
          { permissions:["claim:changeStatus"] }, { permissions:[...grants,"workflow:human"] }, { tenant:"different" }]) {
          const code = await send({ identity });
          assert.ok([401,403].includes(code), "identity should be denied, received " + code);
        }
        assert.equal(await send({ proof:"wrong" }),403);
        assert.ok([403,409].includes(await send({ body:{version:2} })));
        attempts.push(...await Promise.all([send(), send()]));
        return null; // Drop the successful reply after commit.
      });
      await assert.rejects(worker("run-once"), failed);
      assert.deepEqual(proxy.errors, []);
      assert.deepEqual(proxy.received, [{revision:1}]);
      if (mode === "reconcile") {
        assert.equal(attempts.filter(x => x === 200).length,1);
        assert.ok(attempts.some(x => [403,409,422].includes(x)), "duplicate status " + attempts.join(","));
        assert.equal(await state(), "failed");
        await worker("retry");
        const counts = await worker("run-once");
        assert.equal(counts.expired, 0);
        assert.equal(counts.overdue, 1);
        assert.equal(counts.needsReview, 1);
        assert.equal(await state(), "done");
        assert.equal(proxy.received.length,1);
      } else {
        assert.deepEqual(attempts, [403]);
        if (mode === "cancel") assert.equal(await state(), "cancelled");
      }
      for (const [index,id] of ids.entries()) {
        const saved = (await request("maker","GET","/" + id)).data;
        const changed = !index && mode === "reconcile";
        assert.equal(saved.status,changed ? "expired":"open");
        assert.equal(saved.version,changed ? 2:1);
        const events = await audit(runtime,env,id,postgres);
        const writes = events.filter(([name]) => name.endsWith("STATUS_CHANGED"));
        assert.equal(writes.length, changed ? 1:0);
        if (changed) assert.equal(writes[0][1],actor);
      }
    });
  }
}
