// A service session grants access only to its own managed child process.
// The browser cannot specify a URL, path, bearer token or message body.
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { UserError } = require("../utils/project");
const { contracts, env: bindingKey } = require("../templates/core/service-links/contract");

const requestId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const deliveryId = /^[a-f0-9]{64}$/;
const pageSize = 32;
const number = (n) => Number.isSafeInteger(n) && n >= 0;
const validSpan = (id) => typeof id === "string" && /^(?!0{16}$)[a-f0-9]{16}$/.test(id);
const code = (n) => number(n) && (n === 0 || (n >= 100 && n <= 599));
const timestamp = (v) =>
  typeof v === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(v) &&
  Number.isFinite(Date.parse(v));
const fail = (message) => {
  throw new UserError(message);
};
const verify = (ok) => {
  if (!ok) fail("Invalid integration status from this service. Upgrade it and restart.");
};
const exact = (body, keys) => Object.keys(body).sort().join(" ") === keys;

// Only return approved scalars, never child-supplied objects, error text,
// application data, headers, endpoint configuration or operator secrets.
function sanitize(cfg, body) {
  const byId = new Map(cfg.integrations.map((link) => [link.id, link]));
  verify(
    body?.service === cfg.service &&
      Array.isArray(body?.integrations) &&
      body.integrations.length === byId.size &&
      Array.isArray(body.traces) &&
      body.traces.length <= 64 &&
      Array.isArray(body.deadLetters) &&
      body.deadLetters.length <= 64,
  );
  const seen = new Set();
  const integrations = body.integrations.map((item) => {
    const link = byId.get(item?.id);
    verify(
      link &&
        !seen.has(link.id) &&
        link.version === item.version &&
        link.enabled === item.enabled &&
        ["closed", "open", "half-open"].includes(item.breaker) &&
        code(item.lastStatus),
    );
    seen.add(link.id);
    const safe = {
      id: link.id,
      version: link.version,
      enabled: link.enabled,
      breaker: item.breaker,
      lastStatus: item.lastStatus,
    };
    for (const field of [
      "sent",
      "received",
      "succeeded",
      "retried",
      "failed",
      "pending",
      "dead",
      "latencyMs",
    ]) {
      verify(number(item[field]));
      safe[field] = item[field];
    }
    return safe;
  });
  const traces = body.traces.map(({ id, traceId, spanId, parentSpanId, eventGroup, operation, status, durationMs, attempt, at }) => {
    const link = byId.get(id);
    verify(
      link &&
        typeof traceId === "string" &&
        /^(?!0{32}$)[a-f0-9]{32}$/.test(traceId) &&
        validSpan(spanId) &&
        (parentSpanId === undefined ||
          (operation === "receive" && validSpan(parentSpanId) && parentSpanId !== spanId)) &&
        (eventGroup === undefined ||
          (link.source === cfg.service && typeof eventGroup === "string" && /^(?!0{32}$)[a-f0-9]{32}$/.test(eventGroup))) &&
        operation === (link.source === cfg.service ? link.protocol : "receive") &&
        code(status) &&
        number(durationMs) &&
        number(attempt) &&
        attempt > 0 &&
        timestamp(at),
    );
    const row = { id, traceId, spanId, operation, status, durationMs, attempt, at };
    if (parentSpanId !== undefined) row.parentSpanId = parentSpanId;
    if (eventGroup !== undefined) row.eventGroup = eventGroup;
    return row;
  });
  const deadLetters = body.deadLetters.map(({ id, deliveryId: key, attempts, status, at }) => {
    verify(
      byId.get(id)?.source === cfg.service &&
        typeof key === "string" &&
        deliveryId.test(key) &&
        number(attempts) &&
        attempts > 0 &&
        code(status) &&
        timestamp(at),
    );
    return { id, deliveryId: key, attempts, status, at };
  });
  const result = { service: cfg.service, integrations, traces, deadLetters };
  if (body.deliveryPageSize === pageSize) result.deliveryPageSize = pageSize;
  return result;
}

// Validate the source, binding and queue again on the way back. A legacy
// monitor can ignore the query and return its shared summary instead.
function deliveryPage(service, link, queue, after, body) {
  verify(
    body?.service === service && body.link === link.id && body.version === link.version &&
    body.queue === queue && body.after === after && timestamp(body.observedAt) &&
    Array.isArray(body.rows) && body.rows.length <= pageSize,
  );
  let previous = after;
  const rows = body.rows.map((item) => {
    verify(item && typeof item === "object");
    const { deliveryId: key, traceId, state, attempts, status, at } = item;
    verify(
      typeof key === "string" && deliveryId.test(key) && key > previous &&
      typeof traceId === "string" && (!traceId || /^[a-f0-9]{32}$/.test(traceId)) &&
      (queue === "confirmed" ? state === "confirmed" && traceId && typeof item.eventGroup==="string" &&
        /^[a-f0-9]{32}$/.test(item.eventGroup) : queue === "failed" ? state === "failed" : ["queued", "leased", "retry", "replay"].includes(state)) &&
      number(attempts) && (state === "queued" ? attempts === 0 : attempts > 0) &&
      (state === "confirmed" ? code(status) && status>=200 && status<300 : state === "failed" || state === "retry" ? code(status) : status === null) &&
      (timestamp(at) || (at === null && ["queued", "replay"].includes(state))),
    );
    previous = key;
    return { deliveryId: key, traceId, state, attempts, status, at, ...(state==="confirmed" ? {eventGroup:item.eventGroup} : {}) };
  });
  verify(body.next === "" || (rows.length === pageSize && body.next === previous));
  return { service, link: link.id, version: link.version, queue, after, next: body.next, observedAt: body.observedAt, rows };
}

function create(root, design, inherited = {}) {
  const file = path.join(fs.realpathSync(root), "integrations/contracts.json");
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.size > 32 << 20 || fs.realpathSync(file) !== file)
    fail("Check the local service contracts.");
  const cfg = contracts(JSON.parse(fs.readFileSync(file, "utf8")), {goCommands:true});
  if (
    cfg.service !== design.name ||
    cfg.integrations.some((link) => link.source !== cfg.service && link.target !== cfg.service)
  )
    fail("The integration bindings belong to another service.");
  const monitor = randomBytes(36).toString("base64url"),
    operator = randomBytes(36).toString("base64url");
  const environment = {
    KIMEPOP_INTEGRATION_MONITOR_TOKEN: monitor,
    KIMEPOP_INTEGRATION_OPERATOR_TOKEN: operator,
  };
  for (const link of cfg.integrations) {
    if (!link.enabled || link.source !== cfg.service) continue;
    const suffixes = link.clientCredentials
      ? ["_ORIGIN", "_TOKEN_URL", "_CLIENT_ID", "_CLIENT_SECRET", "_TOKEN_CA_FILE"]
      : ["_ORIGIN", "_TOKEN"];
    for (const suffix of suffixes) {
      const key = bindingKey(link) + suffix;
      if (Object.hasOwn(inherited, key)) environment[key] = inherited[key];
    }
  }
  const base = "/_kimepop/integrations";
  const redrive = base + "/redrive";
  async function call(d, origin, env) {
    const local = require("./admin").localApi;
    if (d.action === "integrationDeliveries") {
      const link = cfg.integrations.find((l) => l.id === d.linkId);
      if (!exact(d, "action after linkId queue revision version") ||
          !link?.enabled || link.source !== cfg.service || link.version !== d.version ||
          (!["failed", "pending"].includes(d.queue) && !(link.auditReceipts && d.queue==="confirmed")) ||
          typeof d.after !== "string" || (d.after && !deliveryId.test(d.after)))
        fail("Select a current delivery queue for this service.");
      const query = new URLSearchParams({ link: link.id, version: String(link.version), queue: d.queue });
      if (d.after) query.set("after", d.after);
      let response;
      try {
        response = await local(origin, env, { method: "GET", path: base + "?" + query }, undefined, monitor);
      } catch {
        fail("Could not reach the managed service. Check server status.");
      }
      if (response.status === 409) fail("The delivery queue changed. Refresh activity.");
      if (response.status !== 200) fail("The service could not confirm this queue. Check the running service.");
      return deliveryPage(cfg.service, link, d.queue, d.after, response.body);
    }
    const reading = d.action === "integrationStatus";
    const writing = d.action === "redriveIntegration";
    const key = d.id;
    const lookup = d.action === "integrationReceipt";
    if (
      reading
        ? !exact(d, "action revision")
        : typeof key !== "string" ||
          !requestId.test(key) ||
          !(
            (lookup && exact(d, "action id revision")) ||
            (writing &&
              exact(d, "action attempts confirmed deliveryId id linkId revision") &&
              d.confirmed === true &&
              number(d.attempts) &&
              d.attempts > 0 &&
              typeof d.deliveryId === "string" &&
              deliveryId.test(d.deliveryId) &&
              cfg.integrations.some((l) => l.id === d.linkId && l.source === cfg.service && l.enabled))
          )
    )
      fail("Choose one failed delivery in this running service and confirm its latest attempt.");
    const request = writing
      ? { requestId: key, id: d.linkId, deliveryId: d.deliveryId, attempts: d.attempts }
      : undefined;
    let response;
    try {
      response = await local(
        origin,
        env,
        { method: writing ? "POST" : "GET", path: reading ? base : lookup ? redrive + "/" + key : redrive },
        request,
        reading ? monitor : operator,
      );
    } catch {
      if (writing) return { requestId: key, status: "unknown" };
      fail("Could not reach the managed service. Check server status.");
    }
    if (reading) {
      if (response.status !== 200)
        fail("No authorized integration status is available. Check the running service.");
      return sanitize(cfg, response.body);
    }
    if ((lookup && response.status === 404) || (writing && response.status >= 500))
      return { requestId: key, status: "unknown" };
    if (response.status !== (writing ? 202 : 200))
      fail("The delivery or its attempt changed. Reload integration status.");
    const result = response.body;
    if (
      result?.requestId !== key ||
      result.status !== "queued" ||
      !timestamp(result.at) ||
      !cfg.integrations.some((l) => l.id === result.id && l.source === cfg.service) ||
      typeof result.deliveryId !== "string" ||
      !deliveryId.test(result.deliveryId) ||
      !number(result.attempts) ||
      result.attempts < 1 ||
      (writing && Object.keys(request).some((field) => result[field] !== request[field]))
    )
      return { requestId: key, status: "unknown" };
    const { id, deliveryId: message, status, attempts, at } = result;
    return { requestId: key, id, deliveryId: message, status, attempts, at };
  }
  return { environment, call };
}
module.exports = { create, sanitize };
