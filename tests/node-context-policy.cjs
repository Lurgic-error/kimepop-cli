const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizeSpec, specFileBody } = require("../utils/spec");
const policy = {
  version: 2, tenant: "one", organization: "ops",
  rules: [
    { name:"owner", actions:["find","create"], effect:"allow", subject:"creator" },
    { name:"case", actions:["find"], effect:"allow", subject:"assigned", role:"staff", purpose:"inspect", from:"2026-01-01T00:00:00Z", until:"2027-01-01T00:00:00Z" },
    { name:"block", actions:["find"], effect:"deny", subject:"creator", role:"closed" },
    { name:"review", actions:["update"], effect:"allow", subject:"independent" }
  ],
  fields: { memo:{read:"claim:memo:read",write:"claim:memo:write",mask:"last4"} }
};
const spec = { name:"claim",fields:{title:{type:"string",required:true},memo:"string"}, contextPolicy:policy };
test("Node context grants round trip with matching field metadata and no query access",()=>{
  const resolved=normalizeSpec(spec);
  assert.equal(resolved.fields.find(f=>f.name==="memo").readPermission, "claim:memo:read");
  assert.ok(!resolved.queryableFields.some(f=>f.name==="memo"));
  const body=specFileBody(resolved);
  assert.deepEqual(body.contextPolicy,policy);
  assert.deepEqual(body.fields.memo,{type:"string",classification:"restricted",readPermission:"claim:memo:read",writePermission:"claim:memo:write",mask:"last4"});
  assert.deepEqual(specFileBody(normalizeSpec(body)),body);
  for (const [key,value] of Object.entries({classification:"pii",readPermission:"claim:other",writePermission:"claim:weaker",mask:"redact"})) {
    const changed=structuredClone(body);
    changed.fields.memo[key]=value;
    assert.throws(()=>normalizeSpec(changed));
  }
  for(const mutate of [
    s=>s.fields.memo={type:"string",required:true},
    s=>s.fields.memo={type:"string",classification:"pii",writePermission:"claim:more"},
    s=>s.fields.memo={type:"string",filterable:true},
    s=>s.fields.memo={type:"string",searchable:true},
    s=>s.fields.memo={type:"string",visibleWhen:{title:true}},
    s=>s.fields.memo={type:"string",unique:true},
    s=>s.domain="iam",
    s=>s.contextPolicy.rules[0].actions=["assign"],
    s=>Object.assign(s.contextPolicy.rules[0],{actions:["create"],subject:"assigned"}),
  ]){
    const raw=structuredClone(spec);
    mutate(raw);
    assert.throws(()=>normalizeSpec(raw));
  }
});
test("Node context rules intersect time, issuer, purpose, assignment, human identity and denial",()=>{
  const { plan }=require("../templates/core/db/contextPolicy");
  const base={id:"employee",type:"human",grants:["tenant:one","organization:ops","role:staff","purpose:inspect","claim:assigned:42"]};
  const row={claimId:"42",createdBy:{userId:"other"},lastModifiedBy:{userId:"other"}};
  const match=(p={},r={},op="find",at="2026-01-01T00:00:00Z")=>plan(policy,{...base,...p},"claim","claimId",op,Date.parse(at)).accepts({...row,...r});
  assert.ok(match());
  assert.ok(match({},{},"update"));
  assert.ok(!match({},{},"find","2025-12-31T23:59:59Z"));
  assert.ok(!match({},{},"find","2027-01-01T00:00:00Z"));
  for(const p of [{organizationId:"wrong"},{tenantId:"wrong"},{purpose:"wrong"},{grants:["*"]},
    {grants:[...base.grants,"tenant:another"]},{grants:[...base.grants,"organization:*"]},
    {grants:base.grants.map(g=>g.endsWith("42")?"claim:assigned:*":g)}])
    assert.ok(!match(p));
  for(const r of [{claimId:["42"]},{createdBy:{userId:["other"]}},{claimId:"43"}])
    assert.ok(!match({},r));
  const own={createdBy:{userId:base.id}};
  assert.ok(match({},own));
  assert.ok(!match({grants:[...base.grants,"role:closed"]},own));
  assert.ok(!match({},own,"update"));
  assert.ok(!match({type:"service"},{},"update"));
  assert.ok(!match({},{lastModifiedBy:{userId:base.id}},"update"));
});
