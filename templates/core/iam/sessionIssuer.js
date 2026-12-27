// Session-bound JWTs are verified locally first. Only the configured issuer
// or the managed console's private socket may receive a bearer credential.
// A token claim can never supply the address, path, protocol or credentials.
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const unlinked = Symbol("unlinked");
const fail = () => Error("Session confirmation failed.");
// The auth adapter carries the exact per-request permissions array into
// req.user. Keep the proof out of claims, transport bodies and snapshots.
const checked = new WeakMap();

function destination(env) {
  const socketPath = env.KIMEPOP_CONSOLE_IAM;
  if (socketPath) {
    if (env.KIMEPOP_IAM_ORIGIN || !path.isAbsolute(socketPath)) throw fail();
    return { transport: http, options: { socketPath, path: "/session" }, managed: true };
  }
  const raw = env.KIMEPOP_IAM_ORIGIN;
  if (typeof raw !== "string" || !URL.canParse(raw)) throw fail();
  const url = new URL(raw);
  const secure = url.protocol === "https:";
  if (
    url.origin !== raw ||
    url.username ||
    url.password ||
    (!secure && (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port))
  )
    throw fail();
  const prefix = env.KIMEPOP_IAM_PREFIX ?? "/api/v1";
  if (!/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(prefix)) throw fail();
  return {
    transport: secure ? https : http,
    options: {
      hostname: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port || 443,
      path: prefix + "/auth/me",
      rejectUnauthorized: true,
    },
  };
}

async function verifySession(token, claims, auth, env = process.env) {
  const bound = claims.kpSession === true;
  if (
    !auth.jwtIssuer?.trim() ||
    !auth.jwtAudience?.trim() ||
    typeof claims.userId !== "string" ||
    !claims.userId ||
    !Array.isArray(claims.permissions) ||
    !claims.permissions.every((v) => typeof v === "string") ||
    (bound &&
      (typeof claims.sid !== "string" ||
        !claims.sid ||
        claims.kpTenant !== (env.TENANT_ID || "") ||
        claims.kpPurpose !== (env.SERVICE_PURPOSE || "")))
  )
    throw fail();
  const { transport, options, managed } = destination(env);
  const response = await new Promise((resolve, reject) => {
    const req = transport.request(
      {
        ...options,
        method: "GET",
        agent: false,
        signal: AbortSignal.timeout(3000),
        headers: { accept: "application/json", authorization: "Bearer " + token },
      },
      (res) => {
        const chunks = [];
        let length = 0;
        res.on("error", () => reject(fail()));
        res.on("data", (chunk) => {
          length += chunk.length;
          if (length > 65536) res.destroy(fail());
          else chunks.push(chunk);
        });
        res.on("end", () => {
          if (res.statusCode === 204 && managed && !bound) return resolve(unlinked);
          if (res.statusCode !== 200) return reject(fail());
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(fail());
          }
        });
      },
    );
    req.on("error", () => reject(fail()));
    req.end();
  });
  if (response === unlinked) return claims;
  const user = response?.data?.user,
    grants = response?.data?.permissions;
  if (
    response?.success !== true ||
    user?.userId !== claims.userId ||
    !Array.isArray(grants) ||
    !grants.every((g) => typeof g === "string")
  )
    throw fail();
  const permissions = claims.permissions.filter((grant) => grants.includes(grant));
  if (bound) checked.set(permissions, { id: user.userId, grants: new Set(permissions) });
  return { ...user, permissions };
}

function liveSession(req) {
  const user = req.user;
  if (!user?.userId || !Array.isArray(user.permissions)) return false;
  // Local IAM sets this private request field only after checking the
  // session, account and grants. A similarly named JWT property does not count.
  if (process.env.KIMEPOP_ACCOUNT_POLICY && typeof req.accountSession === "string" && req.accountSession)
    return true;
  const proof = checked.get(user.permissions);
  checked.delete(user.permissions);
  return proof?.id === user.userId && user.permissions.every(grant => proof.grants.has(grant));
}
module.exports = { verifySession, liveSession };
