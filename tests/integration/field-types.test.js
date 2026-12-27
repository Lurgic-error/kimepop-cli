const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const request = require("supertest");

const mongo = process.env.KIMEPOP_FIELDS_MONGO === "1";
const driver = mongo ? "mongodb" : process.env.KP_FIELDS_DB || "sqlite";
const client = {sqlite:"better-sqlite3",postgres:"pg",mysql:"mysql2"}[driver];
const available = [...(mongo ? [] : ["knex","mingo",client]),"helmet","swagger-jsdoc"].every(name => {
  try { require.resolve(name); return true; } catch { return false; }
});

test("generated API enforces exact values, protected writes, sequence ownership and link permissions",
  { skip: !available && "Set NODE_PATH to an installed SQLite project's node_modules" }, async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-types-"));
    const root = path.join(cwd, "inventory");
    const run = (dir, ...args) => execFileSync(process.execPath, [path.resolve(__dirname, "../../bin/cli.js"), ...args], {cwd:dir, stdio:"pipe"});
    t.after(() => fs.rmSync(cwd, {recursive:true,force:true}));
    run(cwd, "new", "inventory", "--db", driver);
    run(root, "m", "product", "-f", "name:string!");
    const publicTypes = require("../field-values.json").filter(([declaration]) =>
      !/^(file|image|document|secret|encrypted|sequence|polymorphicRef)/.test(declaration));
    const allFields = publicTypes.map(([type], i) => "example" + i + ":" + type).join(",");
    run(root, "m", "asset", "-f", "title:string!,total:money(30,2)!,serial:sequence,pin:secret!,privateNote:encrypted,photo:image,receipt:document,attachmentId:file,link:polymorphicRef(product)," + allFields);
    const dbPath = mongo || driver==="sqlite" ? path.join(root,"app.db") : process.env["KP_"+driver.toUpperCase()];
    const mysqlPublicKey = driver==="mysql" ? process.env.KP_MYSQL_PUBLIC_KEY : undefined;
    Object.assign(process.env, { NODE_ENV:"test", DATABASE_URL:dbPath, AUTH_MODE:"dev", LOG_LEVEL:"silent",
      KIMEPOP_FIELD_KEY: randomBytes(32).toString("base64") });
    const load = name => require(path.join(root,"src",name));
    let connection;
    if (mongo) {
      connection = await require("./mongo").connect(t, { replicaSet: true });
      const mongoose = load("db").mongoose;
      await mongoose.connect(connection.client.s.url, { dbName:connection.name });
      t.after(() => mongoose.disconnect());
    } else {
      const sql = load("core/db/sql");
      await sql.connect({driver,uri:dbPath,mysqlPublicKey}, true);
      t.after(() => sql.disconnect());
    }
    const core = load("core");
    const app = load("app").createApp();
    const events = [];
    core.eventsHandler.subscribe("ASSET_UPDATED", event => events.push(event));
    const schemas = (await request(app).get("/docs.json")).body.components.schemas;
    assert.ok(!schemas.Asset.properties.pin);
    assert.ok(schemas.CreateAssetRequest.properties.privateNote.writeOnly);
    assert.equal(schemas.CreateAssetRequest.properties.total.properties.amount.type, "string");
    const url = "/api/v1/assets";
    const post = values => request(app).post(url).send(values);
    const total = {amount:"12345678901234567890.00",currency:"TZS"};
    const examples = Object.fromEntries(publicTypes.map(([,value],i) => ["example"+i,value]));
    const payload = {...examples,title:"Test", total, pin:"synthetic-test-pin", privateNote:"private-test"};
    const bad = await post({...payload,total:{...total,amount:1.1}});
    assert.equal(bad.status,400);
    for (const [i,[type,,invalid]] of publicTypes.entries()) {
      const res = await post({...payload, ["example"+i]:invalid[0]});
      assert.equal(res.status,400,type);
    }
    assert.equal((await post({...payload,serial:"9"})).status,400);
    assert.equal((await post({...payload,photo:"foreign"})).status,403);
    assert.equal((await post({...payload,link:{module:"product",id:"missing"}})).status,403);
    const product = await request(app).post("/api/v1/products").send({name:"P"});
    const link = {module:"product",id:product.body.data.productId};
    const responses = await Promise.all([post({...payload,link}), post(payload)]);
    for (const res of responses) {
      assert.equal(res.status,201);
      assert.deepEqual(res.body.data.total,total);
      for (const [key,value] of Object.entries(examples)) assert.deepEqual(res.body.data[key],value,key);
      assert.ok(!("pin" in res.body.data || "privateNote" in res.body.data));
    }
    assert.deepEqual(responses.map(r => r.body.data.serial).sort(), ["1","2"]);
    const id = responses[0].body.data.assetId;
    const patch = changes => request(app).patch(url+"/"+id).send(changes);
    assert.equal((await patch({serial:"10"})).status,400);
    assert.equal((await patch({pin:null})).status,400);
    assert.equal((await patch({photo:"foreign"})).status,403);
    const digest = "a".repeat(64);
    core.configureFileResolver(async ({module, recordId, actor, fileId}) =>
      module === "asset" && recordId === id && actor.userId && fileId === "local"
        ? {fileId, mimeType:"image/png",sha256:digest} : null);
    assert.equal((await patch({receipt:{fileId:"local",sha256:"b".repeat(64)}})).status,403);
    const changed = await patch({attachmentId:"local",photo:"local",receipt:{fileId:"local",sha256:digest},privateNote:"modified-value"});
    assert.equal(changed.status,200);
    assert.equal(changed.body.data.photo,"local");
    assert.ok(!("privateNote" in changed.body.data));
    const { assetRepository } = load("modules/asset/repositories");
    await assert.rejects(assetRepository.create({...payload,assetId:"other",link}), e => e.code === "AUTHORIZATION_ERROR" || e.code === "FORBIDDEN");
    assert.equal(events.length,1);
    assert.ok(!JSON.stringify(events).includes("modified-value"));
    assert.ok(!Object.hasOwn(events[0].changes, "privateNote"));
    const rows = async () => {
      if (mongo) return connection.db.collection("assets").find({}).toArray();
      if (driver!=="sqlite") {
        const db = require("knex")({client, connection:mysqlPublicKey ?
          {uri:dbPath,serverPublicKey:fs.readFileSync(mysqlPublicKey,"utf8")} : dbPath});
        try { return (await db("kp_documents").where({collection:"asset"}).select("payload")).map(r=>JSON.parse(r.payload)); }
        finally { await db.destroy(); }
      }
      const db = require("better-sqlite3")(dbPath,{readonly:true});
      try { return db.prepare("SELECT payload FROM kp_documents WHERE collection='asset'").all().map(r => JSON.parse(r.payload)); }
      finally { db.close(); }
    };
    if (mongo) {
      const projected = await assetRepository.findById(id, {projection:"+pin +privateNote"});
      assert.ok(!("pin" in projected || "privateNote" in projected));
      const opts = {projection:"+pin +privateNote"};
      const list = await assetRepository.findAll(opts);
      const byIDs = await assetRepository.findByIds([id],opts);
      for (const row of [...list.data,...byIDs]) assert.ok(!("pin" in row || "privateNote" in row));
    }
    await assert.rejects(assetRepository.syncCopies({assetId:id}, {privateNote:"untrusted"}), /may not write/);
    const records = await rows();
    const stored = JSON.stringify(records);
    assert.ok(![payload.pin,payload.privateNote,"modified-value"].some(value => stored.includes(value)));
    const record = records.find(v => v.assetId === id);
    assert.ok(await load("core/iam/passwords").verifyPassword(payload.pin,record.pin));
    const { decryptField } = load("core/db/fieldPersistence");
    assert.equal(decryptField(record.privateNote,"asset",id,"privateNote"),"modified-value");
    assert.throws(() => decryptField(record.privateNote,"asset","other","privateNote"));
    const archived = await request(app).patch("/api/v1/products/"+link.id+"/archive").send({reason:"test"});
    assert.ok(archived.status >= 400 && archived.status < 500);
    const read = await request(app).get(url+"/"+id);
    assert.equal(read.status,200);
    assert.ok(!("privateNote" in read.body.data || "pin" in read.body.data));
  });
