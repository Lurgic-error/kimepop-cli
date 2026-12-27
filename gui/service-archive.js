// Retain only redacted event metadata acquired through the service's export
// authorization chain. Never read its database or trust rows from the browser.
const fs = require("node:fs");
const archive = require("./receipt-archive");
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const fail = (message) => {
  throw new UserError(message);
};
const hash = (value) => createHash("sha256").update(value).digest("hex");

function metadata(data, go, scope) {
  if (!Array.isArray(data) || data.length > 100) fail("Check the service history format and size.");
  const events = [],
    seen = new Set();
  for (const row of data) {
    const action = go ? row?.event : row?.action;
    const id = go ? row?.eventId : row?.auditId;
    const at = go ? row?.time : row?.occurredAt;
    if (
      typeof action !== "string" ||
      !/^[A-Z][A-Z0-9_]{0,191}$/.test(action) ||
      typeof id !== "string" ||
      !/^[a-z0-9_-]{1,128}$/i.test(id) ||
      seen.has(id) ||
      typeof at !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(at) ||
      !Number.isFinite(Date.parse(at))
    )
      fail("The service returned an invalid event identity, action or timestamp.");
    seen.add(id);
    // Reading and reviewing history itself appends Go administrative events.
    // They do not describe business operations and are outside this export.
    if (go && /_AUDIT_(READ|EXPORTED)$/.test(action)) continue;
    events.push({ scope, event: hash(id), action, at });
  }
  return events;
}

// Use these JWT claims only to partition local receipts after the service
// has authenticated this exact token and authorized the requested export.
function receiptScope(scope, token) {
  try {
    const c = JSON.parse(Buffer.from(token.split(".")[1], "base64url"));
    const id = c.userId ?? c.sub;
    if (typeof id === "string" && id.trim())
      return hash(
        JSON.stringify([
          scope,
          id,
          c.sub,
          c.iss,
          c.aud,
          c.principalType,
          c.kpTenant,
          c.kpPurpose,
          c.tenant,
          c.purpose,
        ]),
      );
  } catch {
    /* A service with opaque tokens cannot attest a stable owner here. */
  }
  fail("Use an identified service account to retain this history.");
}
module.exports = async function serviceArchive({ dir, scope, target, go, token, read }, input) {
  const reviewing = input.action === "archive-service-review";
  if (!archive.provisioned(dir, target)) {
    if (reviewing) return { archive: null };
    fail("Check the dedicated service archive destination for this record.");
  }
  if (!token) fail("Sign in to the running application before reviewing service retention.");
  if (!read) fail("Enable the generated audit export route before locking events.");
  const snapshot = await read();
  if (snapshot.status !== 200)
    fail("Service export denied or unavailable. Check record access and audit export permissions.");
  const list = metadata(go ? snapshot.body : snapshot.body?.data, go, scope);
  const store = archive(dir, { entries: () => ({ list }) }, { scope: receiptScope(scope, token), target });
  if (reviewing) return { archive: store.review() };
  if (input.action === "archive-service") return store.submit(input);
  if (input.action === "archive-service-verify") return store.verify(input);
  fail("Choose a service archive action.");
};

// Delivery receipts use the same validated, payload-free export as retention.
// No object store, archive key, or record body is needed for this operation.
module.exports.notifications = function notifications(snapshot, go, scope, token) {
  if (snapshot?.status !== 200)
    fail("Service history unavailable. Check record access, audit and export permissions.");
  const events = metadata(go ? snapshot.body : snapshot.body?.data, go, scope);
  return { events, owner: receiptScope(scope, token) };
};

// Bind a permanent receipt to a particular logical source, independent of
// passwords, signing secrets, expiring pre-signed URLs and short-lived sessions.
module.exports.sourceScope = function sourceScope({
  root,
  design,
  target,
  settings,
  environment,
  deployment,
}) {
  const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
  const uri =
    driver === "mongodb" && design.runtime === "node" ? environment.MONGO_URI : environment.DATABASE_URL;
  let database;
  try {
    const connection = require("./database").details(driver, uri, root, design.runtime);
    if (driver === "sqlite") {
      const stat = fs.lstatSync(connection.file, { bigint: true });
      if (!stat.isFile()) throw Error();
      database = [fs.realpathSync(connection.file), String(stat.dev), String(stat.ino)];
    } else {
      database = [
        connection.host.toLowerCase(),
        connection.port,
        connection.database,
        driver === "mongodb" && new URL(uri).protocol,
        connection.params?.get("replicaSet"),
      ];
    }
  } catch {
    fail("Check the service database source before reviewing retention.");
  }
  // The managed API has the private profile. Reviewers see only a digest
  // for those exact permissions. A changed/missing profile cannot match.
  const oidc = settings?.oidcStatus?.();
  if (oidc && !oidc.scope) fail("Review the OIDC service identity before using this archive.");
  return hash(
    JSON.stringify([
      "service-archive-v2",
      root,
      design.runtime,
      driver,
      database,
      settings?.config().active || "",
      deployment?.id,
      deployment?.service,
      deployment?.schema,
      target,
      ...(oidc ? ["oidc", oidc.scope] : [
        environment.TENANT_ID,
        environment.JWT_ISSUER,
        environment.JWT_AUDIENCE,
        environment.SERVICE_PURPOSE,
      ]),
    ]),
  );
};
