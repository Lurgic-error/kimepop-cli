// New-project SQL previews are read-only and share the same compiler as installation.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const gui = require("../gui/server");
const { fixture } = require("./fixtures/database-review.cjs");
const path = require("node:path"), fs = require("node:fs");

const request = {
  name:"inventory", runtime:"node", database:"postgres", module:"crmSurvey",
  columns:[{field:"rating", direction:-1},{field:"code", direction:1}], unique:true,
};
async function start(t, root) {
  const server = await gui({port:"0", chooseFolder:async () => root});
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  return (d, session = "", route = "/index-preview", from = origin) =>
    fetch(origin + route, {
      method:"POST", headers: {Origin:from,"Content-Type":"application/json","X-Kimepop-Session":session},
      body: typeof d === "string" ? d : JSON.stringify(d),
    });
}
test("rejects SQL, unknown columns, stale targets, extra properties, oversized and cross-site requests", async (t) => {
  const post = await start(t);
  assert.equal((await post(request, "", "/index-preview", "https://example.invalid")).status,403);
  assert.equal((await post(" ".repeat(8193))).status,413);
  for (const fields of [
    { sql:"ignored" }, { module:"bad/../module" }, {module:"name'"}, {columns:[]},
    { columns:[{field:"rating",direction:1,sql:"ignored"}] }, { unique:null },
    { columns:[{field:"x'",direction:1}] }, {columns:[{field:"x",direction:0}]},
    { columns:[{field:"x",direction:1},{field:"x",direction:1}] }, { columns:Array(9).fill({field:"rating",direction:1}) },
    { database:"unsupported" }, { runtime:"python" }, {database:"mongodb"}, {table:"private"},
  ]) assert.equal((await post({...request, ...fields})).status,400);
  assert.equal((await post({...request,revision:"untrusted"})).status,403);
});

test("fresh SQL previews match each document index adapter without opening a connection", async (t) => {
  const post = await start(t);
  for (const [runtime,database] of [["node","postgres"],["node","mysql"],["node","sqlite"],["go","mysql"]]) {
    const response = await post({...request,runtime,database});
    assert.equal(response.status,200);
    const result = await response.json();
    assert.equal(result.sourceOnly,true);
    assert.match(result.sql,/UNIQUE INDEX kp_ix_/);
    assert.match(result.sql,database==="mysql"?/^ALTER TABLE kp_documents ADD /:/^CREATE UNIQUE INDEX .* ON kp_documents/);
    assert.match(result.sql,/rating.* DESC,.*code.* ASC/);
    assert.match(result.sql,runtime==="go"?/bucket=/:/collection=/);
    assert.ok(!/postgres:\/\/|password|credential/.test(JSON.stringify(result)));
  }
});

test("a preview matches compiled Go SQL and verifies existing source identity", {
  skip: !process.env.KIMEPOP_GO,
}, async (t) => {
  const {root,run} = fixture(t);
  process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root),"private");
  const post = await start(t,root);
  const {session} = await (await post({},"","/choose")).json();
  const {revision,design} = await (await post({},session,"/project")).json();
  const query = {...request,name:design.name,runtime:"go",revision};
  const response = await post(query,session);
  assert.equal(response.status,200);
  const sql = (await response.json()).sql;
  const file = path.join(root,"internal/modules/crmSurvey/crmSurvey.spec.json");
  const source = JSON.parse(fs.readFileSync(file));
  source.indexes = [{fields:{rating:-1,code:1},options:{unique:true}}];
  fs.writeFileSync(file,JSON.stringify(source));
  const stale = await post(query,session);
  assert.equal(stale.status,409);
  run(["generate","crmSurvey"]);
  const actual = JSON.parse(run(["migrate","diff","--json"])).operations;
  assert.ok(actual.some((operation)=>operation.sql.replace(/;$/, "") === sql.replace(/;$/, "")));
});
