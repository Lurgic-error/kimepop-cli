// Opt-in extension of service-links-live.cjs. Every business change is signed
// and goes through the generated API. Only obsolete delivery rows are seeded.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");

function sourceOptions() {
  const policy = {
    initialStatus: "submitted",
    bulk: true,
    transitions: { submitted: ["approved"], approved: [] },
    workflowPolicy: {
      version: 1,
      guards: [{
        from: "submitted", to: "approved", independent: true, reason: true,
        reviewers: [
          { permission: "review:legal", count: 1 },
          { permission: "review:audit", count: 1 },
        ],
      }],
    },
  };
  return ["--statuses", "submitted,approved", "--module-options", JSON.stringify(policy)];
}

function statusLink(link) {
  return {
    ...link,
    id: "approve-" + link.id,
    trigger: "changeStatus",
    protocol: "event",
    topic: link.sourceModule + ".approved",
    // Keep approval receipts distinguishable from the uppercase create/update.
    mappings: [{ ...link.mappings[0], transform: "lowercase" }],
  };
}

async function seedRetired(root, env, link) {
  // The source is stopped. Use only the private service's generated adapter.
  const config = { driver: env.DB_DRIVER, uri: env.DATABASE_URL };
  const service = path.basename(root);
  assert.equal(link.source, service);
  if (config.driver === "postgres") {
    const db = new URL(config.uri);
    assert.ok(db.hostname === "127.0.0.1" && db.pathname === "/kp_" + service);
  } else {
    assert.equal(config.driver, "sqlite");
    assert.ok(config.uri === path.join(path.dirname(root), service + ".db"));
  }
  const sql = require(path.join(root, "src/core/db/sql"));
  const binding = createHash("sha256").update(JSON.stringify({ ...link, version: 99 })).digest("hex");
  const rows = Array.from({ length: 66 }, (_, index) => {
    const id = index.toString(16).padStart(64, "0");
    const payload = { id, link: link.id, binding, attempts: 1, lastStatus: 403, failedAt: new Date().toISOString() };
    return { collection: "_kp_link_dead", record: id, payload: JSON.stringify(payload) };
  });
  await sql.connect(config);
  try {
    await sql.transaction((tx) => tx("kp_documents").insert(rows));
  } finally {
    await sql.disconnect();
  }
  return rows[1].record;
}

// Project action names and counts only. Do not load private audit snapshots.
async function audit(service) {
  const pg = service.env.DB_DRIVER === "postgres";
  const go = service.runtime === "go";
  let query;
  if (go) {
    query = pg
      ? "SELECT id, event->>'eventName' AS action, event->'metadata'->>'count' AS total FROM kp_audit"
      : "SELECT id, json_extract(event,'$.eventName') AS action, json_extract(event,'$.metadata.count') AS total FROM kp_audit";
  } else {
    query = pg
      ? "SELECT payload::jsonb->>'entityId' AS id, payload::jsonb->>'action' AS action FROM kp_documents"
      : "SELECT json_extract(payload,'$.entityId') AS id, json_extract(payload,'$.action') AS action FROM kp_documents";
  }
  if (pg) {
    const db = new (require("pg").Client)({ connectionString: service.env.DATABASE_URL });
    try {
      await db.connect();
      return (await db.query(query)).rows;
    } finally {
      await db.end();
    }
  }
  const db = require("better-sqlite3")(service.env.DATABASE_URL, { readonly: true, fileMustExist: true });
  try {
    return db.prepare(query).all();
  } finally {
    db.close();
  }
}

async function stats(service, link) {
  const entry = (await service.monitor()).integrations.find((item) => item.id === link.id);
  assert.ok(entry, "Expected the monitored link");
  return entry;
}

async function checkBulk(source, target, link, waitFor) {
  const path = source.route(source.source) + "/bulk";
  const submit = (items) => source.request(source.runtime === "node" ? path.toUpperCase() : path, source.user, { items });
  const sent = await stats(source, link);
  const received = await stats(target, link);
  const before = await source.records(source.source);
  const destination = await target.records(target.target);
  const prior = await audit(source);
  const failed = await submit([{ code: "must-rollback" }, { count: 4 }]);
  assert.ok([400, 422].includes(failed.status), "Missing required mapping must reject the batch");
  assert.equal(failed.delivery, null);
  assert.ok(isDeepStrictEqual(await source.records(source.source), before), "A failed batch changed source rows");
  assert.ok(isDeepStrictEqual(await target.records(target.target), destination), "A rejected or interim write reached the receiver");
  assert.deepEqual(await stats(source, link), sent);
  const prefix = source.source.toUpperCase() + "_";
  const count = (rows, name) => rows.filter((row) => row.action === prefix + name).length;
  const afterFailure = await audit(source);
  for (const name of ["CREATED", "BULK_CREATED"]) {
    assert.equal(count(afterFailure, name), count(prior, name));
  }

  const same = { code: "twin", count: 3, privateNote: "never-export" };
  const made = await submit([same, { code: "zero", count: 0 }, same]);
  assert.equal(made.status, 201);
  assert.equal(made.delivery, "queued");
  assert.equal(made.data.meta.count, 3);
  assert.equal((await source.records(source.source)).length, before.length + 3);
  const after = await audit(source);
  if (source.runtime === "go") {
    const bulk = after.filter((row) => row.action === prefix + "BULK_CREATED");
    assert.equal(bulk.length, 1);
    assert.equal(Number(bulk[0].total), 3);
    assert.equal(count(after, "CREATED"), count(prior, "CREATED"));
  } else {
    assert.equal(count(after, "CREATED"), count(prior, "CREATED") + 3);
  }
  await waitFor("three committed bulk deliveries", async () => {
    const next = await stats(source, link);
    return next.pending === 0 && next.succeeded === sent.succeeded + 3;
  });
  assert.equal((await stats(target, link)).received, received.received + 3);
  const rows = await target.records(target.target);
  assert.equal(rows.length, destination.length + 3);
  const selected = rows.filter((row) => ["TWIN", "ZERO"].includes(row.reference));
  assert.deepEqual(selected.map((row) => row.quantity).sort(), [0, 3, 3]);
  assert.equal(selected.filter((row) => row.reference === "TWIN").length, 2);
  assert.ok(rows.every((row) => row.reference !== "MUST-ROLLBACK" && !Object.hasOwn(row, "privateNote")));
}

async function checkApproval(source, target, original, waitFor) {
  const link = statusLink(original);
  const row = (await source.records(source.source)).find((item) => item.code === "changed");
  assert.equal(row?.status, "submitted");
  const id = row[source.source + "Id"];
  assert.ok(id);
  const record = source.route(source.source) + "/" + id;
  const read = async () => (await source.request(record, source.user)).data.data;
  const vote = async (userId, status, grant) => {
    const actor = source.token({
      userId, principalType: "human",
      permissions: [source.source + ":changeStatus", "workflow:human", grant],
    });
    return source.request(record + "/status", actor, { status, reason: "checked" }, {}, "PATCH");
  };
  await source.advancePolicy();
  const empty = await stats(source, link);
  assert.equal(empty.succeeded + empty.pending + empty.dead, 0);
  const previousUpdate = await stats(source, { id: "notify-" + original.id });
  const destination = await target.records(target.target);
  assert.equal((await vote("migrator", "submitted", "review:legal")).status, 403);
  assert.equal((await read()).version, row.version);
  const adoption = await vote("migrator", "submitted", "workflow:migrate");
  assert.equal(adoption.status, 200);
  assert.equal(adoption.delivery, null, "Policy migration must not dispatch a status link");
  assert.equal((await read()).version, row.version + 1);
  assert.deepEqual(await stats(source, link), empty);
  const interim = await vote("first", "approved", "review:legal");
  assert.equal(interim.status, 200);
  assert.equal(interim.delivery, null, "A partial review must not dispatch a status link");
  assert.equal((await read()).status, "submitted");
  assert.equal((await vote("first", "approved", "review:audit")).status, 403);
  assert.equal((await read()).version, row.version + 2);
  assert.deepEqual(await stats(source, link), empty);
  assert.deepEqual(await stats(source, { id: "notify-" + original.id }), previousUpdate);
  assert.ok(isDeepStrictEqual(await target.records(target.target), destination), "A rejected or interim write reached the receiver");

  await source.stop();
  await source.start();
  const results = await Promise.all(["second", "third"].map((who) => vote(who, "approved", "review:audit")));
  assert.equal(results.filter((r) => r.status === 200 && r.delivery === "queued").length, 1);
  assert.equal(results.filter((r) => [409, 422].includes(r.status) && r.delivery === null).length, 1);
  const approved = await read();
  assert.equal(approved.status, "approved");
  assert.equal(approved.version, row.version + 3);
  const prefix = source.source.toUpperCase() + "_";
  const decisions = (await audit(source)).filter((event) => event.id === id).map((event) => event.action);
  for (const event of ["WORKFLOW_MIGRATED", "WORKFLOW_REVIEWED", "STATUS_CHANGED"]) {
    assert.equal(decisions.filter((action) => action === prefix + event).length, 1);
  }
  await waitFor("single quorum delivery", async () => {
    const final = await stats(source, link);
    return final.pending === 0 && final.succeeded === 1;
  });
  assert.equal((await stats(target, link)).received, 1);
  const rows = await target.records(target.target);
  assert.equal(rows.length, destination.length + 1);
  assert.equal(rows.filter((item) => item.reference === "changed").length, 1);
}

async function exercise(t, source, target, link, waitFor) {
  const noun = source.runtime === "node" ? "mixed-case bulk create" : "bulk create";
  await t.test(source.runtime + " " + noun + " delivers each row and rolls back an unmappable batch",
    () => checkBulk(source, target, link, waitFor));
  await t.test(source.runtime + " dispatches only the winning transition after migration, review and restart",
    () => checkApproval(source, target, link, waitFor));
}

module.exports = { sourceOptions, statusLink, seedRetired, exercise };
