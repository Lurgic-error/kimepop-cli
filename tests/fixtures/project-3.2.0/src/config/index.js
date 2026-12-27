const path = require("path");
const { ACTOR_FIELDS } = require("../core/_generated/actorSnapshot");

// Load .env before anything reads process.env. Everything else in the
// codebase reads from the frozen object below, never process.env directly
// (CLAUDE.md §20).
require("dotenv").config({ path: path.join(__dirname, "..", "..", ".env") });

function required(name, value) {
  if (value === undefined || value === "") {
    throw new Error(
      `Missing required environment variable: ${name}. Copy .env.example to .env and fill it in.`
    );
  }
  return value;
}

// devUser must derive its shape from ACTOR_FIELDS the same way
// authenticate.js's toUser does — otherwise a field declared in
// kimepop.config.js after go-live is never populated under AUTH_MODE=dev, and
// silently reads as null instead of failing loudly. Core fields keep their
// historical DEV_USER_* env var names; a project-declared field gets the same
// convention automatically (employeeId -> DEV_USER_EMPLOYEE_ID).
const DEV_USER_ALIASES = {
  userId: { envVar: "DEV_USER_ID", fallback: "dev-user" },
  fullName: { envVar: "DEV_USER_NAME", fallback: "Local Developer" },
  email: { envVar: "DEV_USER_EMAIL", fallback: "dev@localhost" },
};

function devUserEnvVar(field) {
  if (DEV_USER_ALIASES[field]) return DEV_USER_ALIASES[field].envVar;
  const snake = field.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
  return `DEV_USER_${snake}`;
}

function devUserFallback(field) {
  return DEV_USER_ALIASES[field] ? DEV_USER_ALIASES[field].fallback : `dev-${field}`;
}

const env = process.env.NODE_ENV || "development";
const isProduction = env === "production";

/**
 * Express's `trust proxy` setting takes a boolean, a number of hops, or an
 * IP/CIDR list/preset (e.g. "loopback") — never the literal string "true"
 * or "false". `TRUST_PROXY` is a plain env var, so normalise the common
 * cases and pass anything else (a hop count, a preset name, a CIDR list)
 * straight through as Express itself understands it.
 *
 * `true` is the UNSAFE form, not just the simple one: it tells Express to
 * trust the `X-Forwarded-For` header from every caller, and that header is
 * client-supplied — anyone can set it to whatever `req.ip` they want a
 * request to appear to come from. Left as `true` in front of the IAM auth
 * preset, a single caller can pick their own key for the login rate
 * limiter and every `ipAddress` audit field, from one socket, with no
 * actual proxy involved. The safe forms are a hop count (`1` if there is
 * exactly one reverse proxy in front of this process) or a CIDR list of
 * that proxy's own address(es) — either tells Express exactly how many
 * `X-Forwarded-For` entries to trust, counting from the right, rather than
 * trusting the whole header blindly. `../app.js.ejs` logs a startup warning
 * when this resolves to the literal `true`, the same shape as its
 * `AUTH_MODE=dev` warning.
 */
function parseTrustProxy(raw) {
  if (raw === undefined || raw === "") return false;
  // Case-folded: TRUST_PROXY=True or TRUST_PROXY=TRUE must resolve exactly
  // like TRUST_PROXY=true, not fall through to "anything else" below. That
  // fallthrough passes the raw string on to Express's `trust proxy` setting
  // unchanged, and Express rejects a non-boolean, non-numeric, non-preset
  // string with "invalid IP address: True" at startup — a case mismatch
  // used to crash the app instead of doing what the operator plainly meant.
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

const config = Object.freeze({
  app: {
    name: "project-3.2.0",
    env,
    isProduction,
    port: Number(process.env.PORT || 3000),
    apiPrefix: process.env.API_PREFIX || "/api/v1",
    corsOrigins: (process.env.CORS_ORIGINS || "*")
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean),
    // Must be enabled (a hop count or CIDR list Express understands — see
    // parseTrustProxy's doc comment above for why the bare literal `true`
    // is the UNSAFE form, not the simple one) whenever this app runs behind
    // a reverse proxy or load balancer. Left off, `req.ip` — read by the
    // IAM auth preset's login rate limiter and by every `ipAddress` audit
    // field — resolves to the proxy's own address for every client,
    // collapsing all callers onto one key and one audit trail. Off by
    // default because it is only safe to trust the `X-Forwarded-*` headers
    // when something in front of this process is actually stripping and
    // re-setting them.
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  },

  database: {
    uri: isProduction
      ? required("MONGO_URI", process.env.MONGO_URI)
      : process.env.MONGO_URI || "mongodb://127.0.0.1:27017/project-3.2.0",
    options: {
      maxPoolSize: Number(process.env.MONGO_POOL_SIZE || 10),
      serverSelectionTimeoutMS: Number(process.env.MONGO_TIMEOUT_MS || 10000),
    },
  },

  auth: {
    // "jwt"  — verify a bearer token (the only mode allowed in production)
    // "dev"  — attach a fixed local user so routes are reachable before an
    //          identity provider exists. Refused when NODE_ENV=production.
    mode: process.env.AUTH_MODE || (isProduction ? "jwt" : "dev"),
    jwtSecret: isProduction
      ? required("JWT_SECRET", process.env.JWT_SECRET)
      : process.env.JWT_SECRET || "dev-only-insecure-secret",
    jwtIssuer: process.env.JWT_ISSUER || undefined,
    jwtAudience: process.env.JWT_AUDIENCE || undefined,
    devUser: {
      ...Object.fromEntries(
        ACTOR_FIELDS.map((field) => [
          field,
          process.env[devUserEnvVar(field)] || devUserFallback(field),
        ])
      ),
      // "*" satisfies every authorize() check — local development only.
      permissions: ["*"],
    },
  },

  logging: {
    level: process.env.LOG_LEVEL || (isProduction ? "info" : "debug"),
  },

  uploads: {
    maxFileSizeBytes: Number(process.env.MAX_UPLOAD_BYTES || 10 * 1024 * 1024),
    allowedMimeTypes: (
      process.env.ALLOWED_MIME_TYPES ||
      "application/pdf,image/png,image/jpeg,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
  },
});

// parseTrustProxy is exported so it can be unit-tested directly, independent
// of the module-level config object (which requires a fully-populated
// process.env and the generated ../core/_generated/actorSnapshot to even
// build) — see tests/trustProxyWarning.test.js.
module.exports = { config, parseTrustProxy };
