// Run only with the disposable databases initialized by scripts/verify-gui-live.sh.
const { db, cfg } = require("./env.cjs");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process"),
  { randomBytes, randomUUID } = require("node:crypto");
const { R, KP_LIVE_FIXTURE } = process.env;
if (KP_LIVE_FIXTURE !== "1" || process.cwd() !== __dirname || !/^kpguide[0-9a-f]{8}$/.test(cfg.tag))
  throw Error("Use the disposable verification runner");
const engines = ["sqlite", "postgres", "mysql", "mongodb"];
const random = () => randomBytes(10).toString("hex");

async function exercise(root) {
  const load = (name) => require(path.join(root, "src", name));
  const { connectDatabase, disconnectDatabase } = load("db");
  await connectDatabase();
  const { productRepository: repo } = load("modules/product/repositories");
  const { auditRepository } = load("core/audit/auditRepository");
  const { auditLogSchema } = load("core/audit/auditLog.model");
  const { withTransaction } = load("core/db/withTransaction");
  const app = load("app").createApp();
  const { eventsHandler } = load("core/events");
  const { ProductEvents } = load("modules/product/events");
  const issued = new Set(), published = [];
  for (const type of [ProductEvents.CREATED, ProductEvents.UPDATED]) {
    eventsHandler.subscribe(type, (event) => published.push(event.correlationId));
  }
  const service = await new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
  const origin = "http://127.0.0.1:" + service.address().port + "/api/v1/products";
  const records = async (id) =>
    (await auditRepository.findAll({ filter: { entityType: "Product", entityId: id } })).data;
  const request = async (method, suffix, permissions, payload, userId = "fixture-editor") => {
    const token =
      permissions &&
      require("jsonwebtoken").sign(
        {
          userId,
          email: "sensitive@example.invalid",
          permissions,
        },
        process.env.JWT_SECRET,
        { expiresIn: "2m" },
      );
    const claimed = randomUUID();
    const response = await fetch(origin + suffix, {
      method,
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        "X-Correlation-ID": claimed,
        "Content-Type": "application/json",
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const correlationId = response.headers.get("x-correlation-id");
    assert.ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(correlationId));
    assert.ok(correlationId !== claimed && !issued.has(correlationId));
    issued.add(correlationId);
    return { status: response.status, body: await response.json(), correlationId };
  };
  try {
    const item = () => ({ productId: random(), name: "private-event-data" });
    const first = item();
    await repo.create(first);
    assert.equal((await records(first.productId)).length, 1, "system write must append a durable event");
    assert.equal((await records(first.productId))[0].correlationId ?? null, null);
    let prohibit = true;
    auditLogSchema.path("action").validate(() => !prohibit, "injected failure");
    const blocked = item();
    await assert.rejects(repo.create(blocked));
    await assert.rejects(repo.updateById(first.productId, { name: "rejected" }));
    await assert.rejects(repo.deleteById(first.productId));
    assert.equal(await repo.exists({ productId: blocked.productId }), false);
    assert.equal((await repo.findById(first.productId)).name, first.name);
    assert.equal((await records(first.productId)).length, 1);
    const failed = await request("POST", "", ["product:create"], { name: "reject-admin" });
    assert.ok(failed.status >= 400);
    assert.equal(await repo.exists({ name: "reject-admin" }), false);
    assert.equal((await auditRepository.findAll({ filter: { correlationId: failed.correlationId } })).data.length, 0);
    assert.equal(published.length, 0);
    await withTransaction(require("mongoose"), async (session) => {
      await assert.rejects(repo.create(blocked, { session }));
    }).catch((error) => assert.match(error.message, /rollback|rolling back|abort/i));
    assert.equal(await repo.exists({ productId: blocked.productId }), false);
    prohibit = false;
    const draft = await repo.findById(first.productId);
    await repo.updateById(first.productId, { status: "published" }, { previous: draft });
    assert.ok((await records(first.productId)).some((row) => row.action === "PRODUCT_STATUS_CHANGED"));
    await assert.rejects(
      withTransaction(require("mongoose"), async (session) => {
        await repo.create(blocked, { session });
        throw Error("rollback");
      }),
      /rollback/,
    );
    assert.equal(await repo.exists({ productId: blocked.productId }), false);
    assert.equal((await records(blocked.productId)).length, 0);
    const batch = [item(), item()];
    await repo.createMany(batch);
    const ids = batch.map((i) => i.productId);
    await repo.archiveMany(ids, { isArchived: true });
    await repo.restoreMany(ids, { isArchived: false });
    await repo.syncCopies({ productId: ids[0] }, { name: "copy-refresh" });
    await repo.deleteMany([...ids, random()]);
    assert.deepEqual(
      (await records(ids[0])).map((r) => r.action).sort(),
      [
        "PRODUCT_CREATED",
        "PRODUCT_ARCHIVED",
        "PRODUCT_RESTORED",
        "PRODUCT_COPIES_SYNCED",
        "PRODUCT_DELETED",
      ].sort(),
    );
    assert.equal((await records(ids[1])).length, 4);
    const permissions = ["product:read", "console:audit"];
    const posted = await request("POST", "", ["product:create"], { name: "private-event-data" });
    assert.equal(posted.status, 201);
    const id = posted.body.data.productId,
      audit = "/" + id + "/audit";
    const write = () =>
      request("PATCH", "/" + id, ["product:update"], { name: "private-changes", version: 1 });
    const attempts = await Promise.all([write(), write()]);
    assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 409]);
    const committed = [posted.correlationId, attempts.find((r) => r.status === 200).correlationId];
    assert.deepEqual(published, committed);
    for (const granted of [null, ["product:read"], ["console:audit"]])
      assert.equal((await request("GET", audit, granted)).status, granted ? 403 : 401);
    const viewed = await request("GET", audit, permissions);
    assert.equal(viewed.status, 200);
    assert.equal((await request("GET", audit + "/export", permissions)).status, 403);
    assert.equal((await request("GET", audit, permissions, undefined, "other-user")).status, 403);
    assert.equal(
      (
        await request(
          "GET",
          audit + "/export",
          [...permissions, "console:auditExport"],
          undefined,
          "other-user",
        )
      ).status,
      403,
    );
    const exported = await request("GET", audit + "/export", [...permissions, "console:auditExport"]);
    assert.equal(exported.status, 200);
    assert.deepEqual(exported.body.data, viewed.body.data);
    assert.deepEqual(viewed.body.data.map((r) => r.action).sort(), ["PRODUCT_CREATED", "PRODUCT_UPDATED"]);
    for (const entries of [viewed.body.data, await records(id)]) {
      assert.deepEqual(entries.map((row) => row.correlationId).sort(), committed.slice().sort());
    }
    assert.doesNotMatch(JSON.stringify(viewed.body), /private-|sensitive|fixture-editor/);
    assert.doesNotMatch(JSON.stringify(await records(id)), /private-|sensitive|example.invalid/);
    for (const event of await records(id)) assert.equal(event.actor.userId, "fixture-editor");
    assert.equal((await request("GET", "/" + random() + "/audit", permissions)).status, 404);
  } finally {
    await new Promise((resolve) => service.close(resolve));
    await disconnectDatabase();
  }
}
if (["go", "node"].includes(process.argv[2])) {
  const run = require(path.join(R, "tests/operations-audit.cjs"));
  for (const engine of ["mysql", "mongodb", "postgres"])
    run(process.argv[2], engine, db(process.argv[2], engine, "kpaudit" + random(), true));
} else if (process.argv[2] === "child") {
  exercise(path.join(__dirname, process.argv[3], "catalog")).catch((error) => {
    // Never print database URLs, records, or request/response bodies.
    const line = error.stack?.match(/audit\.cjs:(\d+)/)?.[1];
    console.error("Audit check", line || "startup", error.name, error.code || "");
    process.exit(1);
  });
} else {
  for (const engine of engines) {
    const name = "kpaudit" + random(),
      tmp = path.join(__dirname, name),
      root = path.join(tmp, "catalog");
    fs.mkdirSync(tmp);
    const env = {
      ...(engine === "sqlite"
        ? {
            ...process.env,
            DB_DRIVER: engine,
            NODE_ENV: "test",
            LOG_LEVEL: "silent",
            DATABASE_URL: path.join(tmp, "data.db"),
            KIMEPOP_MIGRATION_ACTOR: "fixture",
          }
        : db("node", engine, name, true)),
      AUTH_MODE: "jwt",
      JWT_SECRET: random() + random(),
      KIMEPOP_CONSOLE_AUDIT: "1",
    };
    function run(dir, ...args) {
      const child = spawnSync(process.execPath, args, { cwd: dir, env, encoding: "utf8", timeout: 120000 });
      if (child.status !== 0)
        throw Error(engine + " " + (child.stderr?.match(/Audit check .*/)?.[0] || "generate/migrate"));
    }
    const cli = path.join(R, "bin/cli.js");
    run(tmp, cli, "new", "catalog", "--db", engine);
    run(root, cli, "m", "product", "-f", "name:string!", "--statuses", "draft,published");
    const policy = path.join(root, "src/modules/product/policies/product.policy.js");
    fs.writeFileSync(
      policy,
      fs
        .readFileSync(policy, "utf8")
        .replace(
          "return true; // kimepop:policy-stub",
          'return actor?.userId === "fixture-editor"; // real ownership rule',
        ),
    );
    const authored = path.join(root, "src/modules/product/repositories/productRepository.js");
    fs.appendFileSync(authored, "\n// preserve-audit-customization\n");
    run(root, cli, "generate", "product");
    run(root, cli, "upgrade", "--allow-dirty");
    assert.ok(fs.readFileSync(authored, "utf8").includes("preserve-audit-customization"));
    if (engine !== "mongodb") run(root, "src/db.js", "migrate");
    run(__dirname, __filename, "child", name);
    console.log(
      "Node",
      engine,
      "audit, rollback, concurrency, regeneration, scoped HTTP and redaction passed",
    );
  }
}
