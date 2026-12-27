const { randomBytes } = require("node:crypto");
const { contracts, env, kind } = require("./contract");

const validId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(id);
const randomHex = (size) => randomBytes(size).toString("hex");
function traceId(header) {
  return traceContext(header).traceId;
}
function traceContext(header) {
  // Keep only validated identifiers. A retry shares its trace with the
  // original attempt, but uses a distinct span.
  const match = typeof header === "string" && /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(header);
  return match && !/^0+$/.test(match[1]) && !/^0+$/.test(match[2])
    ? { traceId: match[1], parentSpanId: match[2] }
    : { traceId: randomHex(16), parentSpanId: "" };
}
function validPayload(link, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  let checked = 0;
  for (const mapping of link.mappings) {
    if (!Object.hasOwn(payload, mapping.to) && !mapping.required) continue;
    const value = payload[mapping.to];
    const type = kind(mapping.type);
    if (
      type === "integer"
        ? !Number.isSafeInteger(value)
        : type === "number"
          ? !Number.isFinite(value)
          : typeof value !== type
    )
      return false;
    checked++;
  }
  return checked === Object.keys(payload).length;
}
function mapFields(link, row) {
  const mapped = Object.create(null);
  for (const field of link.mappings) {
    let value = row[field.from];
    if (value == null && !field.required) continue;
    if (value instanceof Date) value = value.toISOString();
    if (typeof value === "string") {
      if (field.transform === "trim") value = value.trim();
      if (field.transform === "uppercase") value = value.toUpperCase();
      if (field.transform === "lowercase") value = value.toLowerCase();
    }
    mapped[field.to] = value;
  }
  if (!validPayload(link, mapped)) throw Error("Invalid mapped integration fields.");
  return mapped;
}
function trustedOrigin(raw) {
  try {
    const url = new URL(raw);
    if (url.origin !== raw || url.username || url.password) return false;
    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) &&
        ["development", "test"].includes(process.env.NODE_ENV))
    );
  } catch {
    return false;
  }
}
function failure(result, retryable = false) {
  return Object.assign(Error("Integration delivery not confirmed."), result, { retryable });
}
async function readAck(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 1048576) throw Error();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// The issuer is an environment binding, never a project-supplied URL.
// Request one permission and share the delivery deadline with the resource call.
async function clientToken(key, permission, signal, result) {
  const raw = process.env[key + "_TOKEN_URL"];
  const id = process.env[key + "_CLIENT_ID"];
  const secret = process.env[key + "_CLIENT_SECRET"];
  const file = process.env[key + "_TOKEN_CA_FILE"];
  let url, ca;
  try {
    url = new URL(raw);
    if (file) ca = await require("node:fs/promises").readFile(file, { signal });
  } catch {
    throw failure(result);
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    /[?#\\\s]/.test(raw) ||
    !raw.startsWith("https://") ||
    !id ||
    Buffer.byteLength(id) > 1024 ||
    !secret ||
    Buffer.byteLength(secret) > 8192 ||
    signal.aborted
  )
    throw failure(result);
  const encode = (value) =>
    encodeURIComponent(value)
      .replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
      .replace(/%20/g, "+");
  const body = new URLSearchParams({ grant_type: "client_credentials", scope: permission }).toString();
  let response;
  try {
    response = await new Promise((resolve, reject) => {
      const req = require("node:https").request(
        url,
        {
          signal,
          ca,
          agent: false,
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
          method: "POST",
          auth: encode(id) + ":" + encode(secret),
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
        },
        resolve,
      );
      req.on("error", reject);
      req.end(body);
    });
  } catch {
    throw failure(result, true);
  }
  const status = response.statusCode;
  if (status !== 200) {
    response.destroy();
    throw failure(result, status === 408 || status === 429 || status >= 500);
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 32768) throw Error();
      chunks.push(chunk);
    }
    const grant = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (
      typeof grant.access_token !== "string" ||
      typeof grant.token_type !== "string" ||
      grant.token_type.toLowerCase() !== "bearer"
    )
      throw Error();
    return grant.access_token;
  } catch {
    throw failure(result);
  }
}

// A single attempt, always with a stable delivery ID. Never follow redirects
// carrying an authorization header. Only the durable worker retries a call.
async function invoke(input, id, payload, trace = randomHex(16)) {
  const result = { status: 0, traceId: trace, spanId: randomHex(8), duplicate: false };
  const [link] = contracts({ version: 1, service: input.source, integrations: [input] }, {dispatch:true}).integrations;
  const key = env(link);
  const origin = (process.env[key + "_ORIGIN"] || "").replace(/\/$/, "");
  if (
    !link.enabled ||
    !validId(id) ||
    !validPayload(link, payload) ||
    !/^[a-f0-9]{32}$/.test(trace) ||
    !trustedOrigin(origin)
  )
    throw failure(result);
  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body) > 1048576 || !validPayload(link, JSON.parse(body))) throw failure(result);
  const signal = AbortSignal.timeout(link.timeoutMs);
  const token = link.clientCredentials
    ? await clientToken(key, link.permission, signal, result)
    : process.env[key + "_TOKEN"] || "";
  if (token.length > 16384 || !/^[A-Za-z0-9._~+/-]{32,16384}={0,2}$/.test(token)) throw failure(result);
  const headers = {
    authorization: "Bearer " + token,
    "content-type": "application/json",
    "idempotency-key": id,
    "x-kimepop-integration": link.id,
    "x-kimepop-source": link.source,
    "x-kimepop-version": String(link.version),
    "x-kimepop-tenant": link.tenant || "default",
    "x-correlation-id": trace,
    traceparent: "00-" + trace + "-" + result.spanId + "-01",
  };
  if (link.organization) headers["x-kimepop-organization"] = link.organization;
  if (link.protocol === "queue") headers["x-kimepop-queue"] = link.topic;
  if (link.protocol === "event") headers["x-kimepop-topic"] = link.topic;
  let response;
  try {
    response = await fetch(origin + link.path, {
      method: link.method,
      body,
      headers,
      signal,
      redirect: "manual",
    });
  } catch {
    throw failure(result, true);
  }
  result.status = response.status;
  if (!response.ok || response.headers.get("x-kimepop-receipt") !== id) {
    await response.body?.cancel().catch(() => {});
    throw failure(result, [408, 429].includes(result.status) || result.status >= 500);
  }
  let ack;
  try {
    ack = await readAck(response);
  } catch {
    throw failure(result);
  }
  if (ack?.success !== true) throw failure(result);
  result.duplicate = ack.duplicate === true;
  return result;
}

module.exports = { invoke, mapFields, randomHex, traceContext, traceId, validId, validPayload };
