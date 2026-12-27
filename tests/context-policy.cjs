const test = require("node:test"),
  assert = require("node:assert/strict");
const { sample } = require("./fixtures/workflow-service.cjs");
const service = require("./fixtures/related-rules.cjs");
const { validateBehavior } = require("../gui/web/domain.mjs");
const scope = ["tenant:north", "organization:records", "purpose:review"];
const setPolicy = (m) => {
  m.fields.find((f) => f.name === "evidence").required = true;
  m.fields.push({ name: "memo", type: "string", required: false, array: false, arg: "" });
  m.behavior.contextPolicy = {
    fields: { memo: { read: "claim:viewMemo", write: "claim:editMemo", mask: "redact" } },
    version: 1,
    tenant: "north",
    organization: "records",
    rules: [
      { name: "enter", effect: "allow", actions: ["create"], subject: "creator", role: "applicant" },
      { name: "owner", effect: "allow", actions: ["find"], subject: "creator", role: "applicant" },
      {
        name: "staff",
        effect: "allow",
        actions: ["find", "update"],
        subject: "assigned",
        role: "reviewer",
        purpose: "review",
      },
      { name: "suspended", effect: "deny", actions: ["find", "update"], subject: "any", role: "suspended" },
    ],
  };
};
test("context policy validates closed operations and bounded windows", async () => {
  const {
    modules: [m],
  } = await sample("go");
  setPolicy(m);
  const validate = (m, driver = "go:sqlite") => validateBehavior(m, driver);
  validate(m);
  validate(m, "node:sqlite");
  for (const change of [
    (p) => p.rules.push(p.rules[0]),
    (p) => (p.rules[0].actions = ["unknown"]),
    (p) => (p.version = 0),
    (p) => (p.rules[0].role = "*"),
    (p) => (p.rules[1].from = "yesterday"),
    (p) => Object.assign(p.rules[1], { from: "2030-02-01T00:00:00Z", until: "2030-01-01T00:00:00Z" }),
    (p) => (p.rules[0].effect = "permit"),
    (p) => (p.rules[0].token = "raw"),
    (p) => (p.tenant = "*"),
    (p) => (p.fields.memo.read = "*"),
    (p) => (p.fields.memo.mask = "raw"),
  ]) {
    const copy = structuredClone(m);
    change(copy.behavior.contextPolicy);
    assert.throws(() => validate(copy));
    assert.throws(() => validate(copy, "node:sqlite"));
  }
});
for (const runtime of ["node", "go"]) test(
  "real " + runtime + " service scopes reads, lookup and totals through assignments and exact grants after regeneration",
  {
    timeout: 240000,
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
  },
  async (t) => {
    const { request, workspace, server, run, design } = await service(t, runtime, setPolicy);
    const base = ["claim:*", "claim:editMemo", "role:applicant", ...scope];
    const make = async (who, quantity) => {
      const result = await request(
        who,
        "POST",
        "",
        { cost: "12.34", quantity, evidence: "visible", memo: "withheld" },
        base,
      );
      assert.equal(result.code, 201);
      return result.data.claimId;
    };
    const id = await make("alice", 1);
    const other = await make("bob", 2);
    const reader = ["claim:*", "role:reviewer", "claim:assigned:" + id, ...scope];
    const read = (who, grants, suffix = "/" + id) => request(who, "GET", suffix, undefined, grants);
    assert.equal((await read("alice", base)).code, 200);
    assert.equal((await read("bob", base)).code, 403);
    assert.equal((await read("clerk", reader)).code, 200);
    assert.equal((await read("clerk", reader)).data.memo, "****");
    assert.equal((await read("clerk", [...reader, "claim:viewMemo"])).data.memo, "withheld");
    assert.equal((await request("clerk", "PATCH", "/" + id, { memo: "unapproved" }, reader)).code, 403);
    for (const grants of [
      [...reader, "role:suspended"],
      ["claim:*", "role:reviewer", "claim:assigned:" + other, ...scope],
      ["*"],
      ...reader.slice(1).map((excluded) => reader.filter((g) => g !== excluded)),
      [...reader, "tenant:west"],
      [...reader, "organization:external"],
    ])
      assert.equal((await read("clerk", grants)).code, 403);
    for (const suffix of ["", "/lookup?ids=" + id + "," + other, "?q=visible"]) {
      const result = await read("clerk", reader, suffix);
      assert.equal(result.code, 200, suffix);
      assert.equal(result.data.length, 1, suffix.startsWith("/lookup") ? "lookup" : suffix || "list");
      if (suffix.startsWith("/lookup")) assert.equal(result.data[0].id, id);
      else assert.equal(result.meta.total, 1);
      assert.ok(!JSON.stringify(result).includes(other));
      assert.ok(!JSON.stringify(result).includes("withheld"));
    }
    assert.equal((await request("clerk", "PATCH", "/" + other, { quantity: 3 }, reader)).code, 403);
    const mixed = await request("clerk","PATCH","/bulk",{
      items:[id,other].map(claimId=>({claimId,quantity:8}))
    },reader);
    assert.equal(mixed.code,403,"preflight the entire selection");
    assert.equal((await read("alice",base)).data.quantity,1);
    assert.equal((await read("bob",base,"/"+other)).data.quantity,2);
    assert.equal((await request("clerk","PATCH","/"+id+"/archive",{reason:"example"},reader)).code,403);
    assert.equal((await request("clerk","DELETE","/"+id,{reason:"example"},reader)).code,403);
    assert.equal((await request("clerk", "PATCH", "/" + id, { quantity: 3 }, reader)).code, 200);
    const state = workspace.read();
    assert.deepEqual(
      state.design.modules[0].behavior.contextPolicy,
      design.modules[0].behavior.contextPolicy,
    );
    delete state.design.modules[0].behavior.contextPolicy;
    await assert.rejects(workspace.review(state.revision, state.design), /policy/i);
    await server.stop();
    run("generate");
    run("generate");
    await server.start(design, "restart", new AbortController().signal, []);
    assert.equal((await read("clerk", reader)).data.quantity, 3);
    assert.equal((await read("clerk", reader, "/" + other)).code, 403);
  },
);

test("Node specifications never silently drop incomplete context policies", () => {
  const { normalizeSpec } = require("../utils/spec");
  assert.throws(
    () => normalizeSpec({ name: "claim", fields: { title: "string" }, contextPolicy: { version: 1 } }),
    /context policy|policy version/i,
  );
});
const nodeLive={skip:process.env.KP_OPERATIONS_LIVE!=="1",timeout:240000};
test("real Node same-module relationships check Find even while creating a different record", nodeLive, async t => {
  const { request } = await service(t, "node", m => {
    setPolicy(m);
    m.fields.push({ name: "prior", type: "ref", arg: "claim", array: false, required: false });
  });
  const base = ["claim:*", "role:applicant", ...scope];
  const create = (actor, grants, prior) => request(actor, "POST", "", {
    cost: "12.34", quantity: 1, evidence: "unchanged", prior,
  }, grants);
  const first = await create("applicant", base);
  assert.equal(first.code, 201);
  const id = first.data.claimId;
  assert.equal((await create("other", base, id)).code, 422, "unavailable target");
  assert.equal((await create("applicant", [...base, "role:suspended"], id)).code, 422, "target read denied");
  assert.equal((await create("applicant", base, id)).code, 201);
  const approved = [...base, "claim:assigned:" + id, "role:reviewer"];
  assert.equal((await create("reviewer", approved, id)).code, 201, "a reviewer can link an assigned target");
});
test("Node existing service accepts a reviewed context policy after upgrade and preserves authored code",nodeLive,async t=>{
  const fs=require("node:fs"),path=require("node:path");
  let policy;
  const instance=await service(t,"node",m=>{
    setPolicy(m);
    policy=m.behavior.contextPolicy;
    delete m.behavior.contextPolicy;
  });
  const {request,workspace,server,root,run}=instance;
  const input={cost:"12.34",quantity:1,evidence:"existing",memo:"private"};
  const initial=await request("creator","POST","",input);
  assert.equal(initial.code,201);
  const url="/"+initial.data.claimId;
  assert.equal((await request("peer","GET",url)).data.memo,"private");
  await server.stop();
  const core=path.join(root,"src/core/db/contextPolicy.js");
  fs.unlinkSync(core);
  const authored=path.join(root,"src/modules/claim/policies/claim.policy.js");
  fs.appendFileSync(authored,"\n// customer authored policy\n");
  const original=fs.readFileSync(authored);
  const propose=()=>{
    const old=workspace.read();
    old.design.modules[0].behavior.contextPolicy=structuredClone(policy);
    return workspace.review(old.revision,old.design);
  };
  const before=workspace.read();
  await assert.rejects(propose(), /upgrade.*context policy/i);
  assert.equal(before.revision,workspace.read().revision);
  workspace.apply((await workspace.review(before.revision,before.design,"upgrade")).id);
  assert.ok(fs.existsSync(core));
  workspace.apply((await propose()).id);
  const approved=workspace.read();
  assert.deepEqual(approved.design.modules[0].behavior.contextPolicy,policy);
  assert.equal(approved.staleRecordScopes,undefined);
  const onDisk=require(path.join(root,"src/modules/claim/claim.spec.js"));
  assert.equal(onDisk.fields.memo.classification,"restricted");
  assert.equal(onDisk.fields.memo.readPermission,"claim:viewMemo");
  for(let i=0;i<2;i++){
    run("generate");
    assert.equal(workspace.read().revision,approved.revision);
    assert.deepEqual(fs.readFileSync(authored),original);
  }
  await server.start(approved.design,"test",new AbortController().signal,[]);
  assert.equal((await request("peer","GET",url)).code,403);
  assert.equal((await request("creator","GET",url,undefined,["claim:*","role:applicant",...scope])).data.memo,"****");
  const view=await request("creator","GET",url,undefined,["claim:*","role:applicant","claim:viewMemo",...scope]);
  assert.equal(view.data.memo,"private");
});
test("Node managed startup rejects a stale policy, ungenerated changes and a missing context guard",nodeLive,async t=>{
  const fs=require("node:fs"),path=require("node:path");
  const {root,workspace,server,run}=await service(t,"node",setPolicy);
  await server.stop();
  const spec=path.join(root,"src/modules/claim/claim.spec.js");
  const raw=require(spec);
  const start=()=>server.start(workspace.read().design,"test",new AbortController().signal,[]);
  const refuses=async ()=>{
    assert.deepEqual(workspace.read().staleRecordScopes,["claim"]);
    await assert.rejects(start(),/regenerate.*record access/i);
  };
  raw.contextPolicy.version++;
  raw.contextPolicy.rules[0].role="reviewer";
  fs.writeFileSync(spec,"module.exports = "+JSON.stringify(raw)+";\n");
  await refuses();
  run("generate");
  assert.equal(workspace.read().staleRecordScopes,undefined);
  const guard=path.join(root,"src/core/db/contextPolicy.js");
  const bytes=fs.readFileSync(guard);
  fs.unlinkSync(guard);
  await refuses();
  assert.throws(()=>run("generate"),e=>/upgrade.*context policy/i.test(String(e.stderr)));
  fs.writeFileSync(guard,bytes);
  assert.equal(workspace.read().staleRecordScopes,undefined);
  fs.writeFileSync(guard,Buffer.concat([bytes,Buffer.from("\n// unreviewed guard\n")]));
  await refuses();
  fs.writeFileSync(guard,bytes);
  const schema=path.join(root,"src/modules/claim/_generated/schema.js");
  const generated=fs.readFileSync(schema,"utf8");
  fs.writeFileSync(schema,generated.replace('"role":"reviewer"','"role":"another"'));
  await refuses();
  fs.writeFileSync(schema,generated);
  await start();
});
test(
  "reviewing field grants requires the current runtime and preserves authored files on upgrade",
  {
    skip: !process.env.KIMEPOP_PREVIOUS_GO || !process.env.KIMEPOP_GUI_TEST_GO,
    timeout: 240000,
  },
  async (t) => {
    const fs = require("node:fs"),
      path = require("node:path"),
      { execFileSync } = require("node:child_process");
    const current = process.env.KIMEPOP_GUI_TEST_GO;
    let project, policy;
    try {
      process.env.KIMEPOP_GUI_TEST_GO = process.env.KIMEPOP_PREVIOUS_GO;
      project = await require("./fixtures/workflow-service.cjs").generate(t, "go", (m) => {
        setPolicy(m);
        policy = m.behavior.contextPolicy;
        delete m.behavior.contextPolicy;
      });
    } finally {
      process.env.KIMEPOP_GUI_TEST_GO = current;
    }
    const { root, env } = project;
    const authored = path.join(root, "internal/modules/claim/customer_test.go");
    const original = 'package module\n\nimport "testing"\n\nfunc TestCustomer(t *testing.T) {}\n';
    fs.writeFileSync(authored, original, { flag: "wx" });
    const opts = { cwd: root, env, stdio: "pipe" },
      run = (...args) => execFileSync(current, args, opts);
    const open = () => require("../gui/project")(root, [current]);
    const propose = async (ws) => {
      const state = ws.read();
      state.design.modules[0].behavior.contextPolicy = structuredClone(policy);
      return ws.review(state.revision, state.design);
    };
    const initial = open().read().revision;
    await assert.rejects(propose(open()), /Upgrade.*context policy/i);
    run("upgrade", "--allow-dirty", "--dry-run");
    assert.equal(open().read().revision, initial);
    run("upgrade", "--allow-dirty");
    const ws = open();
    ws.apply((await propose(ws)).id);
    const rev = open().read().revision;
    for (let i = 0; i < 2; i++) {
      run("generate");
      const read = open().read();
      assert.equal(read.revision, rev);
      assert.deepEqual(read.design.modules[0].behavior.contextPolicy, policy);
      assert.equal(fs.readFileSync(authored, "utf8"), original);
    }
    execFileSync("go", ["test", "-count=1", "./internal/modules/claim"], opts);
  },
);
