// Durable request replay for the generated, authenticated single-row JSON routes.
// Never persist a request/response body, a raw key, grants or principal attributes.
const { createHash } = require("node:crypto");
const sql = require("./sql");
const { hasPermission } = require("../utils/authorize");
const {
  AuthorizationError,
  ConflictError,
  ValidationError,
  SystemError,
  isRetryableTransactionError,
} = require("../builders/errors/types");

const bucket = "_request_receipts";
const collision = new Error("Competing receipt");
const digest = (value) =>
  createHash("sha256")
    .update(
      JSON.stringify(value, (k, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((key) => [key, v[key]]),
            )
          : v,
      ),
    )
    .digest("hex");
const hexadecimal = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const blocked = () => {
  throw new AuthorizationError();
};
const unavailable = () => {
  throw new SystemError("Request replay is unavailable.");
};
const invalid = () => {
  throw new ValidationError(
    "Use one Idempotency-Key of up to 200 bytes on a single-record JSON create or update.",
  );
};
const stale = () => {
  throw new ConflictError("Request key or record conflict.");
};

function enable(schema, options) {
  if (
    !schema.$kimepopJournal ||
    !options.module ||
    !options.read ||
    !Number.isSafeInteger(options.seconds) ||
    options.seconds < 1 ||
    options.seconds > 2592000 ||
    !require("../audit/durable").supportsRequestReplay ||
    !require("../builders/buildMakeRoutes").supportsRequestReplay ||
    !require("../utils/controllerCallback").supportsRequestReplay
  )
    throw Error("Upgrade the framework before enabling request replay.");
  return Object.freeze(options);
}

// Auth middleware has already run. Identity snapshots may omit the tenant or
// purpose. Obtain these only from the same verified principal, never app data.
function identity(req) {
  const { auth } = require("../../config").config;
  const user = req.user;
  if (!user || typeof user.userId !== "string" || !user.userId.trim()) blocked();
  const claims =
    auth.mode === "dev"
      ? user
      : process.env.OIDC_DISCOVERY === "true"
        ? require("../iam/oidc").verifiedPrincipal(req)
        : require("../iam/tokens").verifyAccessToken((req.get("authorization") || "").replace(/^Bearer /, ""), {
            secret: auth.jwtSecret,
            issuer: auth.jwtIssuer,
            audience: auth.jwtAudience,
          });
  if ((claims.userId ?? claims.sub) !== user.userId) blocked();
  const same = (...keys) => {
    const values = keys.flatMap((key) => [user[key], claims[key]]).filter((v) => v != null);
    if (values.some((v) => typeof v !== "string" || v !== values[0])) blocked();
    return values[0] || "";
  };
  return digest([
    auth.mode,
    claims.iss || "",
    user.userId,
    same("principalType"),
    same("kpTenant", "tenant", "tenantId", "tenant_id"),
    same("kpPurpose", "purpose", "servicePurpose", "service_purpose"),
    same("organizationId", "organization_id"),
    process.env.TENANT_ID || "",
    process.env.SERVICE_PURPOSE || "",
  ]);
}

// A unique claim is made before any business write. A concurrent first use
// can surface a duplicate key before Mongo labels the write as retryable.
async function reserve(session, model, key, now) {
  const filter = { collection: bucket, record: key };
  const table = "kp_documents";
  const collection = sql.ready() ? null : model.db.collection(bucket);
  let prior;
  if (collection) prior = (await collection.findOne({ _id: key }, { session }))?.data;
  else {
    const row = await session(table).where(filter).first();
    if (row) prior = JSON.parse(row.payload);
  }
  if (prior !== undefined) {
    if (
      !prior ||
      !Number.isSafeInteger(prior.expires) ||
      prior.expires < 1 ||
      !hexadecimal(prior.request) ||
      !hexadecimal(prior.result) ||
      !hexadecimal(prior.access) ||
      typeof prior.id !== "string" ||
      !prior.id.trim()
    )
      unavailable();
    if (prior.expires > now) return { prior };
  } else if (collection) {
    try {
      await collection.insertOne({ _id: key, data: null }, { session });
    } catch (error) {
      if (error?.code === 11000) throw collision;
      throw error;
    }
  } else await session(table).insert({ ...filter, payload: "{}" });
  return {
    async save(receipt) {
      const count = collection
        ? (await collection.updateOne({ _id: key }, { $set: { data: receipt } }, { session })).matchedCount
        : await session(table)
            .where(filter)
            .update({ payload: JSON.stringify(receipt) });
      if (count !== 1) unavailable();
    },
  };
}

function storageFailure(error) {
  if (error === collision || isRetryableTransactionError(error)) throw error;
  unavailable();
}

function start(req, route, grants) {
  // Do not change the behavior of services which never opted into receipts.
  // Defer any error until the repository confirms that the module opted in.
  const token = req.get("idempotency-key");
  if (
    !route ||
    !req.is("application/json") ||
    req.files ||
    req.file ||
    !token?.trim() ||
    /,/.test(token) ||
    Buffer.byteLength(token) > 200 ||
    req.rawHeaders?.filter((h, i) => i % 2 === 0 && h.toLowerCase() === "idempotency-key").length !== 1
  )
    return { claim: invalid };
  let caller;
  try {
    caller = identity(req);
  } catch {
    return { claim: blocked };
  }
  if (!grants.every((grant) => typeof grant === "string")) return { claim: blocked };
  const access = digest([...new Set(grants)].sort());
  let request;
  try {
    request = digest([req.method, req.baseUrl, req.path, req.params, req.query, req.body]);
  } catch {
    return { claim: invalid };
  }
  let seen;
  return {
    async claim(session, model, action, idField) {
      const config = model.schema.$kimepopReplay;
      if (
        !route.authorized ||
        config.read !== route.permission ||
        idField !== route.idField ||
        !hasPermission(grants, route.write) ||
        typeof route.find !== "function"
      )
        blocked();
      if (action !== route.action) invalid();
      const key = digest([config.module, caller, token]);
      const now = Math.floor(Date.now() / 1000);
      let claim;
      try {
        claim = await reserve(session, model, key, now);
      } catch (error) {
        storageFailure(error);
      }
      if (claim.prior) {
        if (!hasPermission(grants, config.read) || access !== claim.prior.access) blocked();
        if (request !== claim.prior.request) stale();
        seen = claim.prior;
        // Abort here, before entity hooks, domain event publication, audit or
        // delivery. The controller envelope is resolved against a fresh read.
        stale();
      }
      return async (row) => {
        const id = row?.[idField];
        if (typeof id !== "string" || !id.trim()) unavailable();
        try {
          await claim.save({ request, access, id, result: digest(row), expires: now + config.seconds });
        } catch (error) {
          storageFailure(error);
        }
      };
    },
    async finish(response, context) {
      if (!seen || response?.statusCode !== 409 || response.body?.error?.code !== "CONFLICT") return response;
      const current = await route.find({
        ...context,
        method: "GET",
        body: {},
        query: {},
        params: { [route.idField]: seen.id },
      });
      if (current?.statusCode !== 200) return current;
      const row = current.body?.data;
      if (row?.[route.idField] !== seen.id || digest(row) !== seen.result) return response;
      return {
        statusCode: route.action === "CREATED" ? 201 : 200,
        body: { success: true, message: "Request already committed.", data: row },
      };
    },
  };
}
module.exports = { start, enable, collision, invalid };
