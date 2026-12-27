// One reservation covers every applicable limit. Counters live in the
// service's own database and share its transaction contract across processes.
const { createHash } = require("node:crypto");
const { withTransaction } = require("./withTransaction");
const sql = require("./sql");

const collection = "_kp_request_budgets";
const windowMs = 60_000;
const names = ["perUser", "perTenant", "perEndpoint"];

function parseTrafficPolicy(text) {
  if (!text) return {};
  const invalid = () => {
    throw Error("Invalid KIMEPOP_TRAFFIC_POLICY");
  };
  if (typeof text !== "string" || text.length > 2048) invalid();
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    invalid();
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  // Only a flat map of whole numbers is supported. Reject repeated names
  // (including case variants) instead of allowing a later zero to win.
  const entries = Object.entries(value);
  if (
    (text.match(/:/g) || []).length !== entries.length ||
    (text.match(/:\s*\d+\s*(?=[,}])/g) || []).length !== entries.length
  )
    invalid();
  const policy = {};
  for (const [key, limit] of entries) {
    const name = names.find((n) => n.toLowerCase() === key.toLowerCase());
    if (!name || Object.hasOwn(policy, name) || !Number.isSafeInteger(limit) || limit < 0 || limit > 2 ** 30)
      invalid();
    policy[name] = limit;
  }
  return policy;
}

// Bounded key space for the backing rows. Discard expired counters on
// access to a shard. No actor identifiers or request URLs are persisted.
async function readShard(tx, record, now) {
  const row = sql.ready()
    ? await tx("kp_documents").where({ collection, record }).first()
    : await require("mongoose")
        .connection.db.collection(collection)
        .findOne({ _id: record }, { session: tx });
  if (!row) return {};
  const entries = JSON.parse(row.payload);
  if (!entries || typeof entries !== "object" || Array.isArray(entries))
    throw Error("Invalid request counters");
  for (const [key, entry] of Object.entries(entries)) {
    if (
      !/^[a-f0-9]{64}$/.test(key) ||
      !key.startsWith(record) ||
      !Number.isSafeInteger(entry?.until) ||
      entry.until < 1 ||
      !Number.isSafeInteger(entry.used) ||
      entry.used < 1
    )
      throw Error("Invalid request counter");
    if (entry.until <= now) delete entries[key];
  }
  return entries;
}

async function writeShard(tx, record, entries) {
  const payload = JSON.stringify(entries);
  if (sql.ready()) {
    await tx("kp_documents")
      .insert({ collection, record, payload })
      .onConflict(["collection", "record"])
      .merge(["payload"]);
  } else {
    await require("mongoose")
      .connection.db.collection(collection)
      .updateOne({ _id: record }, { $set: { payload } }, { session: tx, upsert: true });
  }
}

async function reserve(budgets) {
  const mongoose = sql.ready() ? null : require("mongoose");
  const attempt = () =>
    withTransaction(
      mongoose,
      async (tx) => {
        const now = Date.now();
        const writes = new Map();
        for (const [key, limit] of budgets) {
          const record = key.slice(0, 3);
          const entries = writes.get(record) || (await readShard(tx, record, now));
          const counter = entries[key] || { until: now + windowMs, used: 0 };
          if (counter.used >= limit) return false;
          entries[key] = { until: counter.until, used: counter.used + 1 };
          writes.set(record, entries);
        }
        for (const [record, entries] of writes) await writeShard(tx, record, entries);
        return true;
      },
      { requireTransaction: true },
    );
  try {
    return await attempt();
  } catch (error) {
    // Two first requests can race to create a MongoDB shard. A duplicate
    // key aborts that transaction. Read the winning counter before charging.
    if (!mongoose || error.code !== 11000) throw error;
    return attempt();
  }
}

function requestLimits(env) {
  const { perUser, perEndpoint, perTenant } = parseTrafficPolicy(env.KIMEPOP_TRAFFIC_POLICY);
  if (!perUser && !perEndpoint && !perTenant) return () => [];
  const tenant = env.TENANT_ID || "";
  return (method, path) => [
    async function enforceRequestLimits(req, res, next) {
      const deny = (status, code, message) =>
        res.status(status).json({ success: false, message, error: { code, details: [] } });
      const budgets = new Map();
      function add(kind, id, limit) {
        const key = createHash("sha256")
          .update(JSON.stringify([kind, tenant, id]))
          .digest("hex");
        budgets.set(key, limit);
      }
      if (perUser) {
        if (typeof req.user?.userId !== "string" || !req.user.userId.trim())
          return deny(401, "AUTHENTICATION_ERROR", "An authenticated user ID is required.");
        add("user", req.user.userId, perUser);
      }
      if (perTenant) add("tenant", "", perTenant);
      if (perEndpoint) add("endpoint", [method, req.baseUrl.toLowerCase(), path], perEndpoint);
      try {
        if (!(await reserve(budgets))) {
          res.set("Retry-After", "60");
          return deny(429, "RATE_LIMITED", "Request budget exhausted.");
        }
      } catch {
        return deny(503, "LIMIT_UNAVAILABLE", "Could not verify request limits.");
      }
      return next();
    },
  ];
}

module.exports = { requestLimits, parseTrafficPolicy };
