// Optional delivery attached to the operator's existing deadline lease.
// Never pass record identifiers, user data, endpoints or credentials to
// the receipt ledger or to a service handler.
const fs = require("node:fs");
const https = require("node:https");
const { createHash, createHmac, timingSafeEqual, X509Certificate } = require("node:crypto");
const bad = () => { throw Error("Deadline delivery unavailable."); };
const table = "kp_documents";
const ledger = id => ({ collection: "_deadline_receipts", record: id });
const team = v => typeof v === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(v);
const safeReceipt = v => typeof v === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,199}$/.test(v);
const hex = v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const key = v => typeof v === "string" && Buffer.byteLength(v) >= 32 && Buffer.byteLength(v) <= 4096;
function valid(n) {
  return !!n && typeof n === "object" && !Array.isArray(n) &&
    Object.keys(n).every(k => ["team", "template", "escalation", "after", "from", "to"].includes(k)) &&
    team(n.team) && ["overdue", "follow-up"].includes(n.template) &&
    (n.from === undefined && n.to === undefined ||
      typeof n.from === "string" && n.from && typeof n.to === "string" && n.to && n.from !== n.to) &&
    (n.escalation === undefined && n.after === undefined ||
      team(n.escalation) && n.escalation !== n.team && Number.isInteger(n.after) && n.after >= 1 && n.after <= 10080);
}
function matchesGuard(n, g) {
  return g.withinMinutes > 0 && (n.from === undefined && n.to === undefined || n.from === g.from && n.to === g.to);
}
function endpoint(value) {
  if (typeof value !== "string" || value.length > 2048 || !/^https:\/\/[^/]+\/[^?#\\\s]*$/.test(value)) bad();
  const url = new URL(value);
  if (!url.hostname || url.username || url.password || url.href !== value) bad();
  return url;
}
function roots(file) {
  if (file === undefined) return;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > 1024 * 1024) bad();
  const ca = fs.readFileSync(file, "utf8");
  const cert = /-----BEGIN CERTIFICATE-----[\sa-zA-Z0-9+/=]+-----END CERTIFICATE-----/g;
  const certificates = ca.match(cert);
  if (ca.replace(cert, "").trim() || !certificates?.length ||
      certificates.some(pem => !new X509Certificate(pem).ca)) bad();
  return ca;
}
function configure(env) {
  const url = endpoint(env.KIMEPOP_DEADLINE_URL);
  const ca = roots(env.KIMEPOP_DEADLINE_CA);
  const outgoing = env.KIMEPOP_DEADLINE_KEY;
  if (!key(outgoing) || outgoing === env.KIMEPOP_DELIVERY_KEY) bad();
  return { url, ca, outgoing };
}
async function deliver(config, id, recipient, text) {
  const body = JSON.stringify({ channel: "webhook", id, recipient, tenant: "workflow-checks", text, version: 1 });
  const stamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", config.outgoing)
    .update("kimepop-webhook-v1\ndeadline\n" + stamp + "\n" + body).digest("hex");
  return new Promise((resolve, reject) => {
    const req = https.request(config.url, {
      method: "POST", signal: AbortSignal.timeout(5000), agent: false, maxHeaderSize: 16 * 1024,
      ...(config.ca && { ca: config.ca }), minVersion: "TLSv1.3", rejectUnauthorized: true,
      headers: {
        "content-type": "application/json", "content-length": Buffer.byteLength(body),
        "idempotency-key": id, "x-kimepop-key": "deadline", "x-kimepop-time": stamp,
        "x-kimepop-signature": signature,
      },
    }, res => {
      // A receipt is a header sent by this exact host. Never follow redirects
      // or consume a provider response body.
      const receipt = res.headers["x-receipt"];
      res.destroy();
      if (res.statusCode >= 200 && res.statusCode < 300 && safeReceipt(receipt)) resolve(receipt);
      else reject(Error("No gateway acceptance."));
    });
    req.once("error", () => reject(Error("No gateway acceptance.")));
    req.end(body);
  });
}
async function read(tx, id) {
  const row = await tx(table).where(ledger(id)).first("payload");
  if (!row) return;
  const entry = JSON.parse(row.payload);
  if (!entry || Object.keys(entry).sort().join() !== "attempts,receipt,state" ||
      !Number.isSafeInteger(entry.attempts) || entry.attempts < 0 ||
      !["queued", "dispatched", "accepted", "confirmed"].includes(entry.state) ||
      (["accepted", "confirmed"].includes(entry.state) ? !safeReceipt(entry.receipt) : entry.receipt !== "")) bad();
  return entry;
}
async function update(tx, id, entry) {
  if (await tx(table).where(ledger(id)).update({ payload: JSON.stringify(entry) }) !== 1) bad();
}

// Persist intent before making the network call. No DB lock is held during
// delivery. If an acknowledgement is lost the same ID is reused on retry.
async function dispatchDeadline(sql, env, rule, owner, due, now, current) {
  if (!valid(rule) || !Number.isFinite(due) || now <= due) bad();
  const recipients = [rule.team];
  if (rule.escalation && now >= due + 60000 * rule.after) recipients.push(rule.escalation);
  const reminder = rule.template === "follow-up" ? "Follow-up needed. Check the overdue queue." :
    "Deadline passed. Review the overdue queue.";
  const timestamp = new Date(due).toISOString().replace(/(\.\d*?)0+Z$/, "$1Z").replace(".Z", "Z");
  for (const [index, recipient] of recipients.entries()) {
    const id = createHash("sha256").update(JSON.stringify([
      "workflow-checks", owner.module, owner.record, timestamp, recipient, index, rule.template,
      ...(rule.from ? [rule.from, rule.to] : []),
    ])).digest("hex");
    const ready = await sql.transaction(async tx => {
      if (!await current(tx)) return false;
      const row = await read(tx, id);
      if (row) return row.state === "queued" || row.state === "dispatched";
      await tx(table).insert({ ...ledger(id), payload: JSON.stringify({ state: "queued", attempts: 0, receipt: "" }) });
      return true;
    });
    if (!ready) continue;
    const target = configure(env);
    const active = await sql.transaction(async tx => {
      if (!await current(tx)) return false;
      const row = await read(tx, id);
      if (!row || !["queued", "dispatched"].includes(row.state)) return false;
      await update(tx, id, { state: "dispatched", attempts: row.attempts + 1, receipt: "" });
      return true;
    });
    if (!active) continue;
    const receipt = await deliver(target, id, recipient, (index ? "Escalation. " : "") + reminder);
    await sql.transaction(async tx => {
      const row = await read(tx, id);
      if (!row || row.state !== "dispatched") bad();
      await update(tx, id, { ...row, state: "accepted", receipt });
    });
  }
}

async function confirmDeadline(sql, env, stream) {
  const inbound = env.KIMEPOP_DELIVERY_KEY;
  if (!key(inbound) || inbound === env.KIMEPOP_DEADLINE_KEY) bad();
  let size = 0;
  const chunks = [];
  for await (const part of stream) {
    size += part.length;
    if (size > 2048) bad();
    chunks.push(part);
  }
  const proof = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!proof || Object.keys(proof).sort().join() !== "id,receipt,signature") bad();
  const { id, receipt, signature } = proof;
  if (!hex(id) || !safeReceipt(receipt) || !hex(signature)) bad();
  const expected = createHmac("sha256", inbound).update("kimepop-delivered-v1\n" + id + "\n" + receipt).digest();
  if (!timingSafeEqual(Buffer.from(signature, "hex"), expected)) bad();
  await sql.transaction(async tx => {
    const row = await read(tx, id);
    if (!row || row.receipt !== receipt || !["accepted", "confirmed"].includes(row.state)) bad();
    if (row.state === "accepted") await update(tx, id, { ...row, state: "confirmed" });
  });
}
module.exports = { valid, matchesGuard, endpoint, roots, configure, dispatchDeadline, confirmDeadline };
