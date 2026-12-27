const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const test = require("node:test");
const setup = require("./fixtures/postgres-references.cjs");

for (const runtime of ["go", "node"]) test(runtime + " approved PostgreSQL reference checks stay bounded, anonymous, read-only and in scope", {
  skip: !process.env.KP_PRIVATE_PG_BIN || (runtime === "go" && !process.env.KIMEPOP_GO),
  timeout: 300000,
}, async (t) => {
  const { session, root, table, db, version, sql, snapshot, unchanged, previousSource, connect,
    link, volume, resetVolume, addTarget, valid, missing } = await setup(t, runtime);
  const denied = /fixtureName|kp_(?:reader|owner|denied)|physical-only-fixture|public-link-fixture|overflow-|postgres:\/\/|SELECT |::jsonb| -> |repeated|password|token/i;
  const call = (action,body = {}) => session.console.handle("database",{action,...body});
  const testConnection = async () => {
    const {revision} = await call("read");
    const {connection} = await call("test",{revision});
    return { revision, source:session.read().revision, proof:connection.proof };
  };
  const access = await testConnection();
  const list = (body = {}) => call("catalog", {...access, module:"crmSurvey",operation:"references",...body});
  const inspect = (body = {}) => list({operation:"reference-check",field:"recordId",...body});
  const catalog = await list();
  const ref = { field:"recordId", target:"crmRecord", required:false };
  assert.deepEqual(catalog.references, [ref]);
  assert.equal(catalog.readOnly, true);
  assert.equal((await call("read")).canCheckReferences, true);
  assert.deepEqual((await list({module:"crmRecord"})).references,[]);
  assert.ok(!denied.test(JSON.stringify(catalog)));
  assert.ok(!/inspectReferences|inspectRecordId/.test(JSON.stringify(session.read())));
  async function verify(expected) {
    const before = await snapshot();
    const result = await inspect();
    await unchanged(before);
    assert.ok(!denied.test(JSON.stringify(result)));
    assert.equal(result.readOnly,true);
    assert.equal(result.database,db);
    assert.ok(Number.isFinite(Date.parse(result.observedAt)));
    assert.ok(!("approval" in result || "ids" in result || "id" in result || "values" in result || "rows" in result));
    const counts = ["checked","matched","orphans","missing","invalid"];
    if (typeof expected === "string") {
      assert.equal(result.complete,false);
      assert.equal(result.reason,expected);
      assert.ok(counts.every(k => !Object.hasOwn(result,k)));
    } else {
      assert.equal(result.complete,true);
      assert.deepEqual(counts.map(k => result[k]),expected);
      assert.equal(result.module,"crmSurvey");
      for (const [k,v] of Object.entries(ref)) assert.equal(result[k],v);
    }
  }
  await verify([2,1,0,1,0]);
  await link("second",missing);
  await verify([2,1,1,0,0]);
  await link("second",123);
  await verify([2,1,0,0,1]);
  await link("second",null);
  await verify([2,1,0,1,0]);
  await link("second",valid);
  await verify([2,2,0,0,0]);
  for (const module of ["crmSurvey","crmRecord"]) {
    await volume(module);
    await verify("limit");
    await resetVolume();
  }
  if (runtime === "node") {
    await addTarget("duplicate-id-fixture");
    await verify("identity");
    await sql("DELETE FROM kp_documents WHERE collection='crmRecord' AND record='duplicate-id-fixture'");
    await addTarget("unidentified-fixture");
    await sql("UPDATE kp_documents SET payload='{}' WHERE collection='crmRecord' AND record='unidentified-fixture'");
    await verify("identity");
    await sql("DELETE FROM kp_documents WHERE collection='crmRecord' AND record='unidentified-fixture'");
    // The PostgreSQL driver may include part of malformed payloads in its
    // error details. The private host should surface only a safe diagnosis.
    await sql("INSERT INTO kp_documents(collection,record,payload) VALUES('crmRecord','malformed','invalid-private-fixture')");
    await assert.rejects(inspect(), e => e instanceof require("../utils/project").UserError &&
      /reference check/i.test(e.message) && !/invalid-private-fixture/.test(JSON.stringify(e)));
    await sql("DELETE FROM kp_documents WHERE collection='crmRecord' AND record='malformed'");
  }
  await verify([2,2,0,0,0]);
  for (const patch of [{module:"crmRecord"}, {module:"iam"}, {module:"crmSurvey/child"},
    {field:"label"}, {field:["recordId"]}, {field:"token"}, {field:"recordId.more"}, {field:""},
    {source:"different"}, {proof:"different"}, {target:"crmRecord"}, {query:"unsupported"}, {sql:"unsupported"},
    {limit:1}, {tenant:"another"}, {execute:true}, {operation:"references"}])
    await assert.rejects(inspect(patch), e => !denied.test(e.message));
  await sql("REVOKE SELECT ON " + table + " FROM kp_reader");
  await assert.rejects(inspect(), /permission/i);
  await sql("GRANT SELECT ON " + table + " TO kp_reader");
  await sql("ALTER TABLE " + table + " ENABLE ROW LEVEL SECURITY");
  await assert.rejects(inspect(), /permission/i);
  await sql("ALTER TABLE " + table + " DISABLE ROW LEVEL SECURITY");
  await verify([2,2,0,0,0]);
  delete process.env.KIMEPOP_INSPECT_POSTGRES;
  await assert.rejects(inspect(), /not enabled/i);
  process.env.KIMEPOP_INSPECT_POSTGRES = "1";
  const restore = previousSource();
  try { await assert.rejects(inspect(), /changed|profile/i); } finally { restore(); }
  // Only a saved, checked public scalar reference to an inspectable module
  // qualifies. The public draft cannot opt a field back in.
  const moduleRoot = path.join(root,runtime==="go" ? "internal/modules" : "src/modules");
  async function policy(name, edit) {
    const folder = path.join(moduleRoot,name);
    const file = path.join(folder,fs.readdirSync(folder).find(n => /\.spec\.(json|js)$/.test(n)));
    const saved = fs.readFileSync(file,"utf8");
    const raw = runtime === "go" ? {json:saved,prefix:""} : require("../gui/source-inspector").staticNodeSpec(saved);
    const spec = JSON.parse(raw.json);
    edit(spec);
    fs.writeFileSync(file,raw.prefix+JSON.stringify(spec,null,2)+"\n");
    try {
      const authorized = await testConnection();
      assert.deepEqual((await list(authorized)).references,[]);
      await assert.rejects(inspect(authorized),/public reference/i);
    } finally { fs.writeFileSync(file,saved); }
  }
  const original = {type:"ref",to:"crmRecord"};
  for (const options of [{check:false},{array:true},{inList:false},{readPermission:"crmSurvey:private"},
    {status:"active"},{within:"code"},{sensitive:true},{to:"crmSurvey/sub"}]) {
    await policy("crmSurvey", s => { s.fields.recordId={...original,...options}; });
  }
  await policy("crmRecord", s => { s.accessRules=[{field:"label"}]; });
  await policy("crmRecord", s => { s.fields.tenantId={type:"string",internal:true}; });
  connect("kp_denied");
  await assert.rejects(inspect(), /changed/i);
  await assert.rejects(inspect(await testConnection()),/permission/i);
  connect("kp_reader");
  fs.appendFileSync(path.join(root,".env"),"TENANT_ID=isolated-fixture\n");
  const tenant = await testConnection();
  assert.equal((await call("read")).canCheckReferences,false);
  await assert.rejects(inspect(tenant), /tenant|scope/i);
  connect("kp_reader");
  const scoped = await testConnection();
  if (runtime === "go") {
    await sql("INSERT INTO kp_scope VALUES (1,'scoped','private')");
    await assert.rejects(inspect(scoped),/scope|tenant/i);
    await sql("DELETE FROM kp_scope WHERE singleton=1");
  }
  await sql(runtime === "go" ? "UPDATE kp_migrations SET tenant='other-fixture'"
    : "UPDATE kp_documents SET payload=jsonb_set(payload::jsonb,'{project}',to_jsonb('other-fixture'::text))::text WHERE collection='_schema_revisions'");
  await assert.rejects(inspect(scoped),/history/i);
  const dir = path.join(session.console.directory(),"inspection-audit");
  const receipts = fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir,f),"utf8"));
  assert.ok(receipts.every(s => !denied.test(s) && !s.includes(access.proof)));
  const checks = receipts.map(JSON.parse).filter(r => r.operation === "reference-check");
  assert.ok(checks.some(r => r.outcome === "allowed") && checks.some(r => r.outcome === "denied"));
  t.diagnostic(version + " · " + checks.length + " private reference receipts · read-only role, revoked SELECT, row-level security, tenant and owner checks");
});
