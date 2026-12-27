const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { generate } = require("./fixtures/workflow-service.cjs");
const disposableService = require("./fixtures/related-rules.cjs");
const { reviewerIssuer } = require("./fixtures/reviewer-issuer.cjs");
const { normalizeSpec, specFileBody } = require("../utils/spec");
const { generateSchema } = require("../generators/schema");
const { generateSwagger } = require("../generators/swagger");
const { applyBehavior, validateBehavior } = require("../gui/web/domain.mjs");

const skip = process.env.KP_OPERATIONS_LIVE !== "1";
const driver = process.env.KP_RELATED_DB || "sqlite";
const basic = { name: "claim", fields: { quantity: { type: "integer", required: true } } };
const settings = { idempotencySeconds: 120 };

function replay(mod) {
  mod.statuses = [];
  mod.behavior = { ...settings };
}

test("Node replay windows survive declaration, CLI serialization, GUI and compiled API metadata", () => {
  const raw = structuredClone(basic);
  for (const database of ["sqlite", "postgres", "mysql", "mongodb"]) {
    applyBehavior(raw, JSON.stringify(settings), database);
    assert.equal(raw.idempotencySeconds, 120);
    const spec = normalizeSpec(raw);
    assert.equal(spec.idempotencySeconds, 120);
    assert.equal(specFileBody(spec).idempotencySeconds, 120);
    assert.match(generateSchema(spec), /\$kimepopReplay/);
    const docs = generateSwagger(spec);
    assert.equal((docs.match(/Idempotency-Key/g) || []).length, 2);
    assert.equal((docs.match(/x-replay-seconds: 120/g) || []).length, 2);
  }
  const standard = normalizeSpec(basic);
  assert.equal(Object.hasOwn(specFileBody(standard), "idempotencySeconds"), false);
  assert.doesNotMatch(generateSchema(standard), /\$kimepopReplay/);
  assert.doesNotMatch(generateSwagger(standard), /Idempotency-Key/);
});

test("Node replay fails closed on incompatible windows, IAM and operations without Find", () => {
  for (const idempotencySeconds of [0, -1, 0.25, null, false, "90", 2592001]) {
    assert.throws(() => normalizeSpec({ ...basic, idempotencySeconds }), /seconds/);
  }
  for (const invalid of [{ domain: "iam" }, { iam: true }, { actions: ["create"] }, { actions: ["find"] }]) {
    assert.throws(() => normalizeSpec({ ...basic, ...settings, ...invalid }), /business|Find|IAM/);
  }
  assert.throws(
    () =>
      normalizeSpec({
        ...basic,
        customActions: {
          rename: {
            replaySeconds: 60,
            path: "rename",
            event: "RENAMED",
            permission: "claim:rename",
            method: "PATCH",
            set: { quantity: 1 },
          },
        },
      }),
    /replay/i,
  );
  const m = { name: "claim", statuses: [], fields: [], behavior: { idempotencySeconds: 120 } };
  validateBehavior(m, "node:mongodb");
  assert.throws(() => validateBehavior({ ...m, domain: "iam" }, "node:sqlite"), /business/);
  assert.throws(() => validateBehavior(m, "node:oracle"), /seconds/);
});

test(
  "a verified pre-replay record-authority callback remains eligible only for its old scope",
  { skip, timeout: 180000 },
  async (t) => {
    const { root, workspace } = await generate(t, "node", (m) => {
      m.statuses = [];
      m.behavior = { recordScope: "creator" };
    });
    t.after(() => workspace.console.close());
    const iam = require("../commands/upgradeIam");
    const protection = require("../utils/reviewProtection");
    iam.apply(root, iam.plan(root));
    const core = path.join(root, "src/core");
    const file = path.join(core, "utils/controllerCallback.js");
    const original = fs.readFileSync(file, "utf8");
    assert.equal(iam.ready(root, true), true, "fresh generated consumer");
    const beforeContext = original
      .replace("fieldRead, bulk, retry, operation)", "fieldRead, bulk, retry)")
      .replace("          recordOperation: operation,\n", "")
      .replace("            tenantId: req.user?.tenantId,\n            purpose: req.user?.purpose,\n", "")
      .replace(
        /          if \(!replay\?\.finish\)[^]*?\(\) => replay\.finish\(result, request\)\);/,
        "          return replay?.finish ? replay.finish(result, request) : result;",
      );
    assert.equal(
      require("node:crypto").createHash("sha256").update(beforeContext).digest("hex"),
      "d93bc890ea97f2c7b3a4042da4b3b653944e121fd9ca3a8293514ebde8099287",
      "prior request replay callback",
    );
    fs.writeFileSync(file, beforeContext);
    assert.equal(protection.installedContextPolicy(core), false);
    assert.equal(protection.installedRequestReplay(core), true);
    assert.equal(iam.ready(root, true), true, "record access in the previous generator remains available");
    const previous = beforeContext
      .replace("fieldRead, bulk, retry)", "fieldRead, bulk)")
      .replace(/      \/\/ Inbound service deliveries[^]*?(?=      const expiry =)/, "")
      .replace(", expiry, keyed, replay,", ", expiry,")
      .replace(
        /        }, async \(\) => \{\n          const result = await controller\(request\);[^]*?\n        }/,
        "        }, () => controller(request)",
      )
      .replace("module.exports.supportsRequestReplay = true;\n", "");
    assert.equal(
      require("node:crypto").createHash("sha256").update(previous).digest("hex"),
      "5642c8838fa6a469072f6b5863d6ba2f97efcee4a68b160679d4cd02ff0c11ed",
      "prior reference callback",
    );
    fs.writeFileSync(file, previous);
    assert.equal(protection.installedRequestReplay(core), false);
    assert.equal(iam.ready(root, true), true, "already supported record access survives framework update");
    fs.appendFileSync(file, "\n// An authored variation.\n");
    assert.equal(iam.ready(root, true), false);
  },
);

test(
  "Node replay separates signed tenants and publishes once per accepted create",
  { skip, timeout: 300000 },
  async (t) => {
    const { service } = require("./fixtures/workflow-service.cjs");
    const { root, server, env, design } = await service(t, "node", (mod) => {
      replay(mod);
      mod.behavior.recordScope = "creator";
    });
    await server.stop();
    const hooks = path.join(root, "src/modules/claim/handlers/claimHandlers.js");
    const marker = path.join(root, "src/modules/claim/handlers/accepted.txt");
    const old = fs.readFileSync(hooks, "utf8");
    const extended = old.replace(
      "subscribers: {",
      "subscribers: {\n      onCreated: () => require('node:fs').appendFileSync(__dirname+'/accepted.txt','1'),",
    );
    assert.ok(extended !== old);
    fs.writeFileSync(hooks, extended);
    await server.start(design, "restart", new AbortController().signal, []);
    const request = async (tenant, scope = {}) => {
      const token = require("jsonwebtoken").sign(
        { userId: "owner", permissions: ["claim:create", "claim:read"], tenantId: tenant, ...scope },
        env.JWT_SECRET,
        { expiresIn: "2m" },
      );
      const response = await fetch(server.origin() + "/api/v1/claims", {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "Idempotency-Key": "tenant-key",
        },
        body: JSON.stringify({ quantity: 1, cost: "18.00" }),
      });
      const body = await response.json();
      return { status: response.status, id: body.data?.claimId };
    };
    const first = await request("north");
    assert.equal(first.status, 201);
    assert.ok(first.id);
    const same = await request("north");
    assert.ok(same.status === 201 && same.id === first.id);
    const south = await request("south");
    assert.ok(south.status === 201 && south.id !== first.id, "second tenant receives only its own created ID");
    const denied = await request("north", { kpTenant: "south" });
    assert.equal(denied.status, 403);
    assert.equal(denied.id, undefined);
    assert.ok((await request("north")).id === first.id);
    assert.equal(fs.readFileSync(marker, "utf8"), "11", "only accepted creates publish");
  },
);

test(
  "Node staged upgrade restores an older replay writer without replacing authored policies",
  { skip, timeout: 260000 },
  async (t) => {
    const { root, workspace, run } = await generate(t, "node", replay);
    t.after(() => workspace.console.close());
    const hook = path.join(root, "src/modules/claim/policies/claim.policy.js");
    const rel = "src/core/db/requestReplay.js";
    fs.appendFileSync(hook, "\n// Local write rules stay here.\n");
    const content = fs.readFileSync(hook);
    fs.unlinkSync(path.join(root, rel));
    const before = workspace.read();
    assert.equal(before.design.modules[0].behavior.idempotencySeconds, 120);
    await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*replay/i);
    assert.throws(
      () => run("generate"),
      (err) => /upgrade.*replay/i.test(String(err.stderr)),
    );
    assert.throws(
      () => run("m", "report", "-f", "title:string!", "--module-options", JSON.stringify(settings)),
      (err) => /upgrade.*replay/i.test(String(err.stderr)),
    );
    assert.equal(workspace.read().revision, before.revision);
    const plan = await workspace.review(before.revision, before.design, "upgrade");
    assert.equal(fs.existsSync(path.join(root, rel)), false);
    assert.ok(plan.files.some((f) => f.path === rel));
    workspace.apply(plan.id);
    assert.equal(fs.existsSync(path.join(root, rel)), true);
    run("generate");
    assert.ok(fs.readFileSync(hook).equals(content));
    const after = workspace.read();
    assert.equal(after.design.modules[0].behavior.idempotencySeconds, 120);
    const change = structuredClone(after.design);
    change.modules[0].behavior.idempotencySeconds = 240;
    const review = await workspace.review(after.revision, change);
    workspace.apply(review.id);
    assert.equal(workspace.read().design.modules[0].behavior.idempotencySeconds, 240);
    assert.ok(fs.readFileSync(hook).equals(content));
    const authored = path.join(root, "src/modules/claim/use-cases/createClaim.js");
    fs.appendFileSync(authored, "\n// This write has been customized.\n");
    const updated = fs.readFileSync(authored);
    assert.throws(
      () => run("generate"),
      (err) => /authored.*createClaim/i.test(String(err.stderr)),
    );
    assert.ok(fs.readFileSync(authored).equals(updated));
  },
);

test(
  "Node receipt approvals bind tenant, service and the complete paged selection",
  { skip, timeout: 360000 },
  async (t) => {
    const { env, root, run, workspace } = await generate(t, "node", replay);
    t.after(() => workspace.console.close());
    require("node:child_process").execFileSync(process.execPath, ["src/db.js", "migrate"], {
      cwd: root,
      env,
      stdio: "pipe",
    });
    const db = new DatabaseSync(env.DATABASE_URL);
    t.after(() => db.close());
    const insert = db.prepare(
      "INSERT INTO kp_documents(collection,record,payload) VALUES('_request_receipts',?,?)",
    );
    const receipt = {
      id: "synthetic",
      request: "1".repeat(64),
      result: "2".repeat(64),
      access: "3".repeat(64),
      expires: 1,
    };
    db.exec("BEGIN");
    for (let i = 1; i <= 501; i++) insert.run(String(i).padStart(64, "0"), JSON.stringify(receipt));
    db.exec("COMMIT");
    Object.assign(env, {
      KIMEPOP_TENANT_MODE: "isolated",
      TENANT_ID: "north",
      SERVICE_PURPOSE: "claims",
      JWT_ISSUER: "local",
      JWT_AUDIENCE: "records",
    });
    const preview = () => {
      const output = run("migrate", "prune-receipts", "--preview").toString();
      assert.match(output, /active 0 expired 501/);
      const code = /^review ([a-f0-9]{64})$/m.exec(output)?.[1];
      assert.ok(code);
      return code;
    };
    const code = preview();
    const approve = (key) => run("migrate", "prune-receipts", "--approve", key);
    const refuse = () =>
      assert.throws(
        () => approve(code),
        (failure) => /changed/.test(String(failure.stderr)),
      );
    env.TENANT_ID = "south";
    refuse();
    env.TENANT_ID = "north";
    env.SERVICE_PURPOSE = "other";
    refuse();
    env.SERVICE_PURPOSE = "claims";
    db.prepare("UPDATE kp_documents SET payload=? WHERE collection='_request_receipts' AND record=?").run(
      JSON.stringify({ ...receipt, id: "changed" }),
      String(501).padStart(64, "0"),
    );
    refuse();
    assert.match(approve(preview()).toString(), /pruned 501/);
    assert.equal(
      db.prepare("SELECT count(*) n FROM kp_documents WHERE collection='_request_receipts'").get().n,
      0,
    );
  },
);

// Simulate passage of the retention window inside this run's disposable
// database. The CLI never accepts a client-selected clock or collection.
async function expireReceipts({ root, env }) {
  const collection = "_request_receipts";
  if (driver === "mongodb") {
    const client = new (require("mongoose").mongo.MongoClient)(env.MONGO_URI);
    try {
      await client.connect();
      assert.equal(
        (
          await client
            .db()
            .collection(collection)
            .updateMany({}, { $set: { "data.expires": 1 } })
        ).modifiedCount,
        4,
      );
    } finally {
      await client.close();
    }
    return;
  }
  const sql = require(path.join(root, "src/core/db/sql.js"));
  await sql.connect({ driver, uri: env.DATABASE_URL, mysqlPublicKey: env.MYSQL_SERVER_PUBLIC_KEY_FILE });
  try {
    await sql.transaction(async (tx) => {
      const rows = await tx("kp_documents").where({ collection });
      assert.equal(rows.length, 4);
      for (const { record, payload } of rows)
        await tx("kp_documents")
          .where({ collection, record })
          .update({ payload: JSON.stringify({ ...JSON.parse(payload), expires: 1 }) });
    });
  } finally {
    await sql.disconnect();
  }
}

test(
  "Node " + driver + " commits one business change and one private receipt across retries",
  { skip, timeout: 480000 },
  async (t) => {
    let issue;
    const api = await disposableService(
      t,
      "node",
      (mod) => {
        replay(mod);
        mod.behavior.idempotencySeconds = 900;
      },
      {
        reviewerIssuer: async (t, env) => (issue = await reviewerIssuer(t, env)),
      },
    );
    t.after(() => api.workspace.console.close());
    const { server, design, env, workspace } = api;
    assert.equal(workspace.read().design.modules[0].behavior.idempotencySeconds, 900);
    const grants = ["claim:create", "claim:read", "claim:update", "console:audit"];
    async function call(method, suffix, key, payload, auth = grants, actor = "maker", token = undefined) {
      const res = await fetch(server.origin() + "/api/v1/claims" + suffix, {
        method,
        redirect: "error",
        headers: {
          authorization: "Bearer " + (token || issue(actor, auth)),
          // Synchronous CLI runs and service restarts outlive idle sockets.
          connection: "close",
          "content-type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const body = await res.json();
      return { status: res.status, data: body.data, error: body.error?.code };
    }
    const input = { quantity: 2, cost: "18.00", evidence: "Reviewed input" };
    const create = (key, body = input, auth = grants, actor) => call("POST", "", key, body, auth, actor);
    const simultaneous = async (run, status) => {
      const results = await Promise.all(Array.from({ length: 6 }, () => run()));
      assert.deepEqual(
        results.map((r) => r.status),
        Array(6).fill(status),
      );
      assert.ok(results[0].data?.claimId);
      assert.ok(
        results.every(
          (r) => r.data?.claimId === results[0].data.claimId && r.data.version === results[0].data.version,
        ),
        "same result and revision",
      );
      return results[0].data;
    };
    const db = driver === "sqlite" ? new DatabaseSync(env.DATABASE_URL) : null;
    if (db) {
      t.after(() => db.close());
      db.exec(
        "CREATE TRIGGER fail_receipt BEFORE UPDATE ON kp_documents WHEN NEW.collection='_request_receipts' AND json_type(NEW.payload,'$.result')='text' BEGIN SELECT RAISE(ABORT,'synthetic receipt failure'); END",
      );
      const failed = await create("retry-order");
      assert.ok(failed.status >= 500, "failed receipt must roll back records and audit");
      db.exec("DROP TRIGGER fail_receipt");
      assert.equal(
        db
          .prepare(
            "SELECT count(*) n FROM kp_documents WHERE collection='_request_receipts' OR json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.claimId') IS NOT NULL OR json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.auditId') IS NOT NULL",
          )
          .get().n,
        0,
      );
    }
    assert.equal((await create("retry-order", input, ["claim:read"])).status, 403);
    assert.ok([400, 422].includes((await create("retry-order", { ...input, quantity: "bad" })).status));
    for (const key of ["x".repeat(201), "a, b"]) assert.equal((await create(key)).status, 400);
    const created = await simultaneous(() => create("retry-order"), 201);
    assert.equal(created.version, 1);
    const item = "/" + created.claimId;
    const history = async (count) => {
      const response = await call("GET", item + "/audit");
      assert.equal(response.status, 200);
      assert.equal(response.data.length, count, "one audit per committed write");
      assert.equal(JSON.stringify(response).includes("retry-order"), false);
    };
    await history(1);
    for (const reduced of [["claim:create"], ["claim:read"], ["claim:create", "claim:read"]]) {
      const result = await create("retry-order", input, reduced);
      assert.equal(result.status, 403);
      assert.equal(result.data?.claimId, undefined);
    }
    assert.equal((await create("retry-order", { ...input, quantity: 7 })).status, 409);
    assert.equal((await call("POST", "/bulk", "batch-key", { items: [input] })).status, 400);
    await server.stop();
    await server.start(design, "restart", new AbortController().signal, []);
    const again = await create("retry-order", {
      evidence: input.evidence,
      cost: input.cost,
      quantity: input.quantity,
    });
    assert.equal(again.status, 201);
    assert.ok(again.data.claimId === created.claimId, "restart preserved receipt");
    await history(1);
    const other = await create("retry-order", input, grants, "another");
    assert.equal(other.status, 201);
    assert.ok(other.data.claimId !== created.claimId, "principal identity is scoped");
    const updated = await simultaneous(() => call("PATCH", item, "update-order", { quantity: 3 }), 200);
    assert.equal(updated.version, 2);
    assert.equal((await create("retry-order")).status, 409);
    assert.equal((await call("PATCH", item, "update-order", { quantity: 4 })).status, 409);
    assert.equal((await call("GET", item)).data.quantity, 3);
    await history(2);
    const clash = await Promise.all([3, 5].map((quantity) => create("compete", { ...input, quantity })));
    assert.deepEqual(clash.map((r) => r.status).sort(), [201, 409]);
    if (db) {
      const rows = db
        .prepare("SELECT record,payload FROM kp_documents WHERE collection='_request_receipts'")
        .all();
      assert.equal(rows.length, 4);
      assert.ok(
        rows.every(
          (row) =>
            /^[0-9a-f]{64}$/.test(row.record) &&
            !/(retry-order|Reviewed input|maker|another|18\.00|Bearer|claim:read)/.test(row.payload),
        ),
      );
    }
    const inspect = (...args) => {
      const text = api.run("migrate", ...args).toString();
      assert.ok(
        ![item.slice(1), "retry-order", "maker", input.evidence, "Bearer"].some((value) =>
          text.includes(value),
        ),
      );
      return text;
    };
    const refuse = (pattern, ...args) =>
      assert.throws(
        () => inspect("prune-receipts", ...args),
        (error) => pattern.test(String(error.stderr)),
      );
    const preview = (...args) => {
      const text = inspect("prune-receipts", ...args);
      const key = /^review ([0-9a-f]{64})$/m.exec(text)?.[1];
      assert.ok(key && text.includes("prune-receipts --approve " + key), "show the exact confirmation command");
      return key;
    };
    assert.match(inspect("receipts"), /active 4 expired 0/);
    assert.match(inspect("prune-receipts"), /Nothing to prune/);
    await expireReceipts(api);
    const first = preview("--preview");
    if (db) {
      assert.equal(preview(), first);
      assert.equal(preview("--dry-run"), first);
      refuse(/preview|review/i, "--approve", "yes");
      refuse(/preview|review/i, "--approve", first, "--preview");
      refuse(/preview|review/i, "--approve", first, "--dry-run");
      refuse(/preview|review/i, first);
    }
    assert.match(inspect("receipts"), /active 0 expired 4/);
    const fresh = await create("retry-order");
    assert.equal(fresh.status, 201);
    assert.ok(fresh.data.claimId !== created.claimId);
    refuse(/changed/i, "--approve", first);
    assert.match(inspect("receipts"), /active 1 expired 3/);
    const current = preview();
    assert.ok(first !== current);
    if (db) {
      const original = env.DATABASE_URL;
      const copy = original + ".copy";
      db.prepare("VACUUM INTO ?").run(copy);
      env.DATABASE_URL = copy;
      try {
        refuse(/changed/i, "--approve", current);
        assert.match(inspect("receipts"), /active 1 expired 3/);
      } finally {
        env.DATABASE_URL = original;
      }
      db.exec("INSERT INTO kp_documents(collection,record,payload) VALUES('_request_receipts','damaged','{}')");
      refuse(/invalid receipt/i, "--approve", current);
      db.exec("DELETE FROM kp_documents WHERE collection='_request_receipts' AND record='damaged'");
      db.exec(
        "CREATE TRIGGER fail_prune BEFORE DELETE ON kp_documents WHEN OLD.collection='_request_receipts' AND (SELECT count(*) FROM kp_documents WHERE collection='_request_receipts')=3 BEGIN SELECT RAISE(ABORT,'synthetic prune failure'); END",
      );
      refuse(/Cannot verify/, "--approve", current);
      db.exec("DROP TRIGGER fail_prune");
      assert.match(inspect("receipts"), /active 1 expired 3/);
      assert.equal(preview(), current, "the first deletion rolled back");
    }
    assert.match(inspect("prune-receipts", "--approve", current), /pruned 3/);
    assert.match(inspect("receipts"), /active 1 expired 0/);
    refuse(/changed/i, "--approve", current);
    assert.ok((await create("retry-order")).data.claimId === fresh.data.claimId);
    assert.equal((await call("GET", item)).data.quantity, 3);
    await history(2);
  },
);
