// Copy only into the disposable directory initialized by gui-live/env.cjs.
const { db, cfg, port } = require("./env.cjs");
const ready = require("./ready.cjs");
const { spawnSync, spawn } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path");
const { randomBytes } = require("node:crypto");
const assert = require("node:assert/strict");
const { R, KIMEPOP_GO, KP_LIVE_FIXTURE } = process.env;
if (KP_LIVE_FIXTURE !== "1" || process.cwd() !== __dirname || !/^kpguide[0-9a-f]{8}$/.test(cfg.tag))
  throw Error("Use the disposable verification runner");
const cases = ["node:sqlite", "node:postgres", "node:mysql", "go:mysql", "go:mongodb"];
async function check(pair) {
  if (!cases.includes(pair)) throw Error("unsupported fixture");
  const [runtime, engine] = pair.split(":"),
    go = runtime === "go";
  const name = "kpix" + randomBytes(5).toString("hex");
  const tmp = path.join(__dirname, name),
    root = path.join(tmp, "catalog");
  fs.mkdirSync(tmp);
  const env =
    engine === "sqlite"
      ? {
          ...process.env,
          DATABASE_URL: path.join(tmp, "sample.db"),
          AUTH_MODE: "dev",
          NODE_ENV: "test",
          LOG_LEVEL: "silent",
          DB_DRIVER: engine,
          KIMEPOP_MIGRATION_ACTOR: "fixture",
        }
      : db(runtime, engine, name, true);
  env.KIMEPOP_NODE_CLI = path.join(R, "bin/cli.js");
  env.KIMEPOP_GUI_HOME = path.join(tmp, "data");
  const bin = go ? [KIMEPOP_GO] : [process.execPath, env.KIMEPOP_NODE_CLI];
  function run(dir, cmd, ...args) {
    const out = spawnSync(cmd, args, { cwd: dir, env, encoding: "utf8", timeout: 120000 });
    if (out.status !== 0) {
      const hint =
        /(?:upgrade|unsupported|changed|permission|connect|database|project|invalid|indexes|missing|syntax|duplicate)/i.exec(
          out.stderr || "",
        );
      throw Error(
        path.basename(cmd) + " " + args.slice(go ? 0 : 1, go ? 1 : 2) + " " + (hint?.[0] || out.status),
      );
    }
    return out.stdout;
  }
  const cli = (...args) => run(root, ...bin, ...args);
  const inspect = (op, ...args) => JSON.parse(cli("indexes", op, "product", "--json", ...args));
  const apply = (plan) => inspect("apply", "--approve", plan.approval);
  let api,
    origin,
    workspace,
    stage = "generate";
  async function stop() {
    if (api && api.exitCode === null && api.signalCode === null)
      await new Promise((resolve) => {
        api.once("exit", resolve);
        api.kill();
      });
  }
  async function start() {
    const executable = path.join(tmp, "api");
    if (go) run(root, "go", "build", "-p", "1", "-o", executable, ".");
    const p = go ? await port() : 0;
    api = spawn(
      go ? executable : process.execPath,
      go
        ? []
        : [
            "-e",
            `(async()=>{
              await require('./src/db').connectDatabase();
              const service=require('./src/app').createApp().listen(0,'127.0.0.1',()=>process.send({port:service.address().port}));
            })()`,
          ],
      { cwd: root, env: { ...env, HOST: "127.0.0.1", PORT: String(p) },
        stdio: go ? "ignore" : ["ignore", "ignore", "ignore", "ipc"] },
    );
    origin = await ready(api, p);
  }
  async function request(method, suffix, body) {
    const response = await fetch(origin + "/api/v1/products" + suffix, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, data: (await response.json()).data };
  }
  const add = (sku, region = "East") => request("POST", "", { sku, region, name: "Bolt" });
  const query = { fields: { name: 1, region: -1 } },
    unique = { fields: { region: 1, sku: -1 }, options: { unique: true } };
  async function edit(items) {
    const state = workspace.read();
    state.design.modules[0].behavior.indexes = items;
    const preview = await workspace.review(state.revision, state.design);
    workspace.apply(preview.id);
    assert.deepEqual(workspace.read().design.modules[0].behavior?.indexes || [], items);
  }
  try {
    run(tmp, ...bin, "new", "catalog", "--db", engine);
    cli(
      "m",
      "product",
      "-f",
      "name:string!,sku:string!,region:string!",
      "--module-options",
      JSON.stringify({ indexes: [query] }),
    );
    workspace = require(R + "/gui/project")(root, bin);
    stage = "base migration";
    if (go) cli("migrate", "apply");
    else run(root, process.execPath, "src/db.js", "migrate");
    stage = "install query index";
    const first = inspect("plan");
    assert.equal(first.create.length, 1);
    assert.equal(apply(first).active.length, 1);
    stage = "two duplicated values";
    await start();
    assert.equal((await add("A")).status, 201);
    const second = await add("A");
    assert.equal(second.status, 201);
    await stop();
    stage = "review existing duplicate";
    await edit([query, unique]);
    const blocked = inspect("plan");
    assert.equal(blocked.issues.length, 1);
    assert.ok(!blocked.approval);
    stage = "review resolved data";
    await start();
    const patch = () => request("PATCH", "/" + second.data.productId, { sku: "B" });
    assert.equal((await patch()).status, 200);
    const stale = inspect("plan");
    assert.equal((await add("C")).status, 201);
    await stop();
    assert.throws(() => apply(stale));
    const fresh = inspect("plan");
    assert.equal(fresh.records, 3);
    const verified = apply(fresh);
    assert.equal(verified.active.length, 2);
    stage = "native index plan and unique rejection";
    await verifyPhysical(
      engine,
      root,
      env,
      go,
      verified.active.find((i) => i.unique),
    );
    assert.equal(inspect("status").create.length, 0);
    stage = "concurrent insert and update";
    await start();
    const pair = await Promise.all([add("D"), add("D")]);
    assert.deepEqual(pair.map((x) => x.status).sort(), [201, 409]);
    assert.equal((await request("PATCH", "/" + second.data.productId, { sku: "A" })).status, 409);
    assert.equal((await add("A", "West")).status, 201);
    const read = await request("GET", "?region=East");
    assert.equal(read.status, 200);
    assert.equal(read.data.length, 4);
    await stop();
    stage = "retire only managed unique index";
    await edit([query]);
    const remove = inspect("plan");
    assert.equal(remove.drop.length, 1);
    assert.equal(apply(remove).active.length, 1);
    await start();
    assert.equal((await add("A")).status, 201);
    console.log(pairName(runtime, engine), "passed");
  } catch (e) {
    console.error(
      pair,
      stage,
      e.code === "ERR_ASSERTION" ? String(e.message).slice(0, 140) : e.message.slice(0, 90),
    );
    process.exitCode = 1;
  } finally {
    await stop();
    workspace?.console.close();
  }
}
function pairName(runtime, engine) {
  return runtime + ":" + engine;
}
(async () => {
  for (const pair of process.argv.length > 2 ? process.argv.slice(2) : cases) await check(pair);
})().catch(() => {
  console.error("fixture failed");
  process.exitCode = 1;
});

// The adapter's transaction guard alone could hide a missing unique index.
// Probe directly through each native driver and request the physical plan.
async function verifyPhysical(driver, root, env, go, item) {
  const { connect, details } = require(R + "/gui/database");
  const { expression } = require(R + "/templates/core/db/indexKey");
  const bucket = go
    ? require("node:crypto")
        .createHash("sha256")
        .update(JSON.stringify(["record", "catalog", "product"]))
        .digest("hex")
    : "product";
  const config = details(driver, env.DATABASE_URL, root, go ? "go" : "node");
  await connect(driver, config, env, async (native) => {
    if (driver === "mongodb") {
      const docs = native.collection("kp_documents");
      const existing = await docs.findOne({ bucket, "indexed.region": "East", "indexed.sku": "A" });
      assert.ok(existing);
      const result = await docs
        .find({ bucket, "indexed.region": "East", "indexed.sku": "A" })
        .hint(item.name)
        .explain();
      assert.ok(JSON.stringify(result.queryPlanner).includes(item.name));
      await assert.rejects(docs.insertOne({ ...existing, _id: "probe" }), (e) => e.code === 11000);
      return;
    }
    const left = expression(driver, bucket, "region", go);
    if (driver === "sqlite") {
      const plan = native
        .prepare("EXPLAIN QUERY PLAN SELECT record FROM kp_documents WHERE " + left + "=?")
        .all('"East"');
      assert.ok(plan.some((p) => p.detail.includes(item.name)));
      const file = new (require("node:sqlite").DatabaseSync)(config.file);
      try {
        assert.throws(
          () =>
            file.exec(
              "INSERT INTO kp_documents SELECT collection,'probe',payload FROM kp_documents WHERE collection='product' LIMIT 1",
            ),
          /UNIQUE/,
        );
      } finally {
        file.close();
      }
      return;
    }
    if (driver === "postgres") {
      await native.query("SET enable_seqscan=off");
      const plan = await native.query(
        "EXPLAIN SELECT record FROM kp_documents WHERE " + left + "=left($1::text,52)||md5($1::text)",
        ['"East"'],
      );
      assert.ok(JSON.stringify(plan.rows).includes(item.name));
      await assert.rejects(
        native.query(
          "INSERT INTO kp_documents SELECT collection,'probe',payload FROM kp_documents WHERE collection='product' LIMIT 1",
        ),
        (e) => e.code === "23505",
      );
      return;
    }
    const [plan] = await native.query(
      "EXPLAIN SELECT payload FROM kp_documents WHERE " +
        left +
        "=CONCAT('V',LEFT(HEX(CONVERT(? USING utf8mb4)),286),'!',SHA2(CONVERT(? USING utf8mb4),256))",
      ["East", "East"],
    );
    assert.ok(
      plan[0].possible_keys?.includes(item.name),
      "MySQL did not recognize the runtime equality expression",
    );
    const copy = go
      ? "SELECT 'probe',bucket,revision,payload FROM kp_documents WHERE bucket=? LIMIT 1"
      : "SELECT collection,'probe',payload FROM kp_documents WHERE collection=? LIMIT 1";
    await assert.rejects(
      native.query("INSERT INTO kp_documents " + copy, [bucket]),
      (e) => e.code === "ER_DUP_ENTRY",
    );
  });
}
