// The worker owns a queue lease, not the right to write records. Only the
// business service receives, authenticates and commits a status request.
const { createHash, createHmac, timingSafeEqual } = require("node:crypto");
const https = require("node:https");
const { endpoint, roots } = require("./deadline-notices");
const denied = () => { throw new (require("../builders/errors/types").AuthorizationError)(); };
const invalid = () => { throw Error("Check the private expiry profile."); };
const actorPattern = /^deadline-[a-f0-9]{64}-v\d+$/;
const signedClaims = ["userId","principalType","iat","exp","permissions","iss","aud","nbf","jti","sub"];
const registry = new Map();
const digest = data => createHash("sha256").update(data).digest("hex");
const actor = entry => "deadline-" + digest(entry.key) + "-v" + entry.schedule.version;
const id = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const binding = entry => digest(JSON.stringify([entry.key,entry.collection,entry.schedule,entry.expiry]));
const stamp = (lease,record,revision) => createHmac("sha256",lease.Token)
  .update(JSON.stringify(["kimepop-expiry-v1",lease.ID,record,revision])).digest("hex");
const grants = (list, name) => Array.isArray(list) && list.length === 2 &&
  list.includes(name + ":changeStatus") && list.includes(name + ":expire");

function validate(entry) {
  const { expiry:e, schedule:s } = entry;
  if (!e || !/^[a-z][A-Za-z0-9]*$/.test(entry.key) || entry.key !== entry.collection ||
      e.idField !== entry.key + "Id" || !/^[a-zA-Z0-9_-]+$/.test(e.path) || !/^[a-f0-9]{64}$/.test(e.policy) ||
      !s.expireFrom || s.notification) invalid();
}
function register(entry) {
  validate(entry);
  registry.set(actor(entry), entry);
}
// This shape check narrows an operator configuration before transmission.
// Only the generated HTTP verifier authenticates the token for a write.
function tokenShape(token, entry) {
  if (typeof token !== "string" || token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) invalid();
  const jwt = require("jsonwebtoken").decode(token,{ complete:true });
  const p = jwt?.payload, now = Date.now() / 1000;
  if (!p || jwt.header.alg !== "HS256" || p.userId !== actor(entry) || p.principalType !== "service" ||
      p.sub !== undefined && p.sub !== p.userId || !grants(p.permissions,entry.key) ||
      !Number.isSafeInteger(p.iat) || !Number.isSafeInteger(p.exp) || p.exp <= now || p.iat > now ||
      p.exp - p.iat > 3600 || Object.keys(p).some(key => !signedClaims.includes(key))) invalid();
  return p;
}
function credentials(env, entry, path) {
  const url = endpoint(env.KIMEPOP_EXPIRY_URL);
  if (!/^(\/[a-zA-Z0-9_-]+)+$/.test(url.pathname) || !url.pathname.endsWith("/" + path) ||
      !env.KIMEPOP_EXPIRY_CA) invalid();
  const ca = roots(env.KIMEPOP_EXPIRY_CA), token = env.KIMEPOP_EXPIRY_TOKEN;
  const claims = tokenShape(token,entry);
  return { url,ca,token,until:claims.exp*1000 };
}
function profile(env, entry) {
  validate(entry);
  return credentials(env,entry,entry.expiry.path);
}
function principal(req) {
  const proof = req.get("x-kimepop-expiry");
  const user = req.user?.userId;
  if (proof == null && !actorPattern.test(user)) return;
  try {
    const entry = registry.get(user);
    const { config } = require("../../config");
    const { auth, app } = config;
    if (!entry || !grants(req.user.permissions,entry.key) || req.method !== "PATCH" ||
        !/^[a-f0-9]{64}$/.test(proof) || auth.mode !== "jwt" ||
        process.env.OIDC_DISCOVERY === "true" || process.env.KIMEPOP_ACCOUNT_POLICY ||
        process.env.KIMEPOP_IAM_ORIGIN || process.env.KIMEPOP_CONSOLE_IAM ||
        process.env.KIMEPOP_TENANT_MODE || process.env.TENANT_ID || process.env.SERVICE_PURPOSE) denied();
    const record = req.params?.[entry.expiry.idField];
    if (!id(record) || req.originalUrl !== app.apiPrefix + "/" + entry.expiry.path + "/" + record + "/status" ||
        Object.keys(req.body || {}).sort().join() !== "reason,status,version" ||
        req.body.status !== "expired" || req.body.reason !== "Scheduled expiry" ||
        !Number.isSafeInteger(req.body.version) || req.body.version < 1) denied();
    const raw = req.get("authorization");
    if (!raw?.startsWith("Bearer ")) denied();
    const token = raw.slice(7);
    // Projection can omit the actor's type. Require the original signed
    // service claim, even if normal middleware was replaced by the author.
    const claims = require("../iam/tokens").verifyAccessToken(token, {
      secret:auth.jwtSecret,issuer:auth.jwtIssuer,audience:auth.jwtAudience,
    });
    tokenShape(token,entry);
    if (claims.userId !== user || claims.principalType !== "service") denied();
    return Object.freeze({ user, proof, record, version:req.body.version, until:claims.exp * 1000 });
  } catch { denied(); }
}

async function active(sql,entry) {
  const row = await sql("kp_documents").where({collection:"_deadline_checks",record:"workflow-checks"}).first("payload");
  const live = row && JSON.parse(row.payload)[actor(entry)];
  if (live?.Status !== "running" || live.ID !== actor(entry) || live.Kind !== "deadlines" || !live.Token ||
      !(Date.parse(live.Until) > Date.now()) || live.Expiry !== binding(entry)) denied();
  return live;
}
async function checkExpiry(entry, session, context, previous, set, statusCommand) {
  const proof = context?.expiry;
  if (!proof || proof.user !== actor(entry) || proof.user !== context.actor?.userId ||
      !grants(context.permissions,entry.key) || typeof session !== "function" ||
      !statusCommand || previous.isArchived || previous.status !== entry.schedule.expireFrom || set.status !== "expired" ||
      previous.version !== proof.version || previous[entry.expiry.idField] !== proof.record ||
      previous.metadata?.workflow?.fingerprint !== entry.expiry.policy || previous.metadata?.workflow?.pending) denied();
  const lease = await active(session,entry);
  if (Date.now() >= proof.until ||
      !timingSafeEqual(Buffer.from(stamp(lease,proof.record,proof.version)),Buffer.from(proof.proof))) denied();
}

async function dispatchExpiry(sql, env, entry, lease, row) {
  const {url,ca,token} = profile(env,entry);
  const version = Number(row.revision);
  if (!id(row.publicid) || !Number.isSafeInteger(version) || version < 1) invalid();
  const latest = await sql.transaction(tx => active(tx,entry));
  if (latest.Token !== lease.Token) invalid();
  const body = JSON.stringify({status:"expired",version,reason:"Scheduled expiry"});
  const proof = stamp(lease,row.publicid,version);
  await new Promise((resolve,reject) => {
    const fail = () => reject(Error("No expiry acknowledgement."));
    const req = https.request(url.href + "/" + row.publicid + "/status", {
      method:"PATCH", agent:false, signal:AbortSignal.timeout(5000), maxHeaderSize:16384,
      minVersion:"TLSv1.3", ca, rejectUnauthorized:true,
      headers: { authorization:"Bearer " + token,"content-type":"application/json",
        "content-length":Buffer.byteLength(body),"x-kimepop-expiry":proof },
    }, res => {
      res.destroy();
      if (res.statusCode === 200) resolve();
      else fail();
    });
    req.once("error",fail);
    req.end(body);
  });
}
module.exports = { validate, register, binding, principal, checkExpiry, dispatchExpiry, profile, credentials };
