// Use a disposable empty database for each SQL test. Migration creates kp_documents.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const request = require("supertest");

const driver = process.env.KP_NUMBER_DB || "sqlite";
const mongo = driver === "mongodb" || driver === "standalone";
const uri = process.env["KP_" + driver.toUpperCase()];
const ready = ["helmet", "swagger-jsdoc", ...(mongo ? [] : ["knex","mingo",
  {sqlite:"better-sqlite3",postgres:"pg",mysql:"mysql2"}[driver]])].every(name => {
  try { require.resolve(name); return true; } catch { return false; }
});

test("number register, reservation and rollback on " + driver, {
  skip: !ready && "Install generated dependencies and set NODE_PATH"
}, async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),"kp-numbers-"));
  t.after(() => fs.rmSync(cwd, {recursive:true,force:true}));
  const root = path.join(cwd,"inventory");
  const run = (cwd,...args) => execFileSync(process.execPath,[require.resolve("../../bin/cli"),...args], {cwd,stdio:"pipe"});
  run(cwd,"new","inventory","--db",mongo?"mongodb":driver);
  run(root,"m","ticket","-f","name:string!,serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled),total:money(30,2)",
    "--statuses","draft,approved,cancelled,archived");
  const specPath = path.join(root,"src/modules/ticket/ticket.spec.js");
  const spec = require(specPath);
  assert.equal(spec.fields.serial.numbering.reserveUntil,"approved");
  Object.assign(spec.fields.serial.numbering,{format:"T-{number}",width:4,start:1});
  spec.fields.name.unique = true;
  fs.writeFileSync(specPath,"module.exports = "+JSON.stringify(spec,null,2)+";\n");
  const policy = path.join(root,"src/modules/ticket/policies/ticket.policy.js");
  fs.appendFileSync(policy,"\n// authored logic\n");
  run(root,"generate");
  run(root,"upgrade","--allow-dirty");
  assert.match(fs.readFileSync(policy,"utf8"), /authored logic/);
  const load = file => require(path.join(root,"src",file));
  const db = driver === "sqlite" ? path.join(root,"db.sqlite") : uri;
  process.env.NODE_ENV="test";
  process.env.AUTH_MODE="dev";
  process.env.LOG_LEVEL="silent";
  if (!mongo) process.env.DATABASE_URL = db;
  let inspect;
  if (mongo) {
    const connection = await require("./mongo").connect(t,{replicaSet:driver==="mongodb"});
    const mongoose = load("db").mongoose;
    await mongoose.connect(connection.client.s.url,{dbName:connection.name});
    t.after(()=>mongoose.disconnect());
    inspect = () => connection.db.collection("_kp_number_register").find({}).toArray();
  } else {
    const sql = load("core/db/sql");
    const mysqlPublicKey = driver==="mysql" ? process.env.KP_MYSQL_PUBLIC_KEY : undefined;
    await sql.connect({driver,uri:db,mysqlPublicKey},true);
    t.after(()=>sql.disconnect());
    const probe = require("knex")({client:{sqlite:"better-sqlite3",postgres:"pg",mysql:"mysql2"}[driver],
      connection:mysqlPublicKey ? {uri:db, serverPublicKey:fs.readFileSync(mysqlPublicKey,"utf8")} :
        driver==="sqlite"?{filename:db}:db, useNullAsDefault:driver==="sqlite"});
    t.after(()=>probe.destroy());
    inspect = async () => (await probe("kp_documents").where({collection:"_number_register"}).select("payload"))
      .map(r=>JSON.parse(r.payload));
  }
  const app = load("app").createApp();
  if (mongo) await load("db").mongoose.model("ticket").init();
  const url = "/api/v1/tickets";
  const total = {amount:"9007199254740993.17",currency:"TZS"};
  const create = name => request(app).post(url).send({name,total});
  const repo = load("modules/ticket/repositories").ticketRepository;
  const first = await create("first");
  if (driver==="standalone") {
    assert.ok(first.status>=400);
    assert.equal((await inspect()).length,0);
    return;
  }
  assert.equal(first.status,201);
  const ticket = first.body.data;
  const docs = (await request(app).get("/docs.json")).body.components.schemas;
  assert.ok(docs.Ticket.properties.metadata.properties.numberStates.properties.serial.readOnly);
  assert.ok(!docs.CreateTicketRequest.properties.metadata);
  assert.equal(ticket.serial,"T-0001");
  assert.deepEqual(ticket.total,total);
  assert.equal(ticket.metadata.numberStates.serial,"reserved");
  const route = url+"/"+ticket.ticketId;
  const move = (status,reason) => request(app).patch(route+"/status").send({status,reason});
  assert.equal((await request(app).patch(route).send({serial:"forged"})).status,400);
  assert.equal((await request(app).delete(route).send({reason:"remove"})).status,422);
  const issued = await move("approved","checked");
  assert.equal(issued.status,200);
  assert.equal(issued.body.data.metadata.numberStates.serial,"issued");
  assert.equal((await move("cancelled","  ")).status,422);
  const cancelled = await move("cancelled","withdrawn");
  assert.equal(cancelled.status,200);
  assert.equal(cancelled.body.data.metadata.numberStates.serial,"void");
  assert.equal((await move("approved")).status,422);
  assert.equal((await request(app).patch(route+"/archive").send({reason:"close"})).status,200);
  assert.equal((await request(app).patch(route+"/restore").send({})).status,422);
  assert.equal((await request(app).delete(route).send({reason:"remove"})).status,422);
  const second = await create("second");
  assert.equal(second.body.data.serial,"T-0002");
  const secondPath = url+"/"+second.body.data.ticketId;
  const direct = await request(app).patch(secondPath+"/status").send({status:"cancelled",reason:"withdrawn"});
  assert.equal(direct.body.data.metadata.numberStates.serial,"void");
  // Duplicate detection runs after number allocation. A failed write must roll back the counter.
  assert.equal((await create("second")).status,409);
  await assert.rejects(repo.create({ticketId:"missingActor",name:"anonymous",status:"draft"}),/actor/i);
  const bulk = await request(app).post(url+"/bulk").send({items:[{name:"rolled back"},{name:"second"}]});
  assert.equal(bulk.status,409);
  const batch = await Promise.all(Array.from({length:6},(_,i)=>create("concurrent"+i)));
  assert.deepEqual(batch.map(r=>r.status),Array(6).fill(201));
  assert.deepEqual(batch.map(r=>r.body.data.serial).sort(),[3,4,5,6,7,8].map(i=>"T-000"+i));
  const concurrent = batch[0].body.data;
  // Pin the same observed revision for both writers. Two HTTP requests
  // can be serialized and a repeated same-status request is a legal no-op.
  const issue = () => repo.updateById(concurrent.ticketId,
    {status:"approved",version:concurrent.version+1,lastModifiedBy:concurrent.createdBy},
    {expectedVersion:concurrent.version});
  const revisions = await Promise.allSettled([issue(),issue()]);
  assert.equal(revisions.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(revisions.find(r=>r.status==="rejected").reason.code,"CONFLICT");
  await assert.rejects(repo.updateById(concurrent.ticketId,{status:"cancelled"},{expectedVersion:concurrent.version}),
    e=>e.code==="CONFLICT");
  const register = await inspect();
  assert.equal(register.filter(e=>e.recordId===concurrent.ticketId && e.kind==="transition").length,1);
  const allocations = register.filter(e=>e.kind==="allocation");
  assert.equal(allocations.length,8);
  assert.equal(new Set(allocations.map(e=>e.reference)).size,8);
  const history = register.filter(e=>e.recordId===ticket.ticketId && e.kind!=="owner").sort((a,b)=>a.version-b.version);
  assert.deepEqual(history.map(e=>e.state),["reserved","issued","void"]);
  assert.equal(history.at(-1).reason,"withdrawn");
  assert.ok(history.every(e=>e.actorId));
  await assert.rejects(repo.deleteMany([ticket.ticketId]), /retained/);
});
