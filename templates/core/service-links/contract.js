// Validate on generation and at startup. The only accepted network input in
// a design is a collection path. Credentials and origins stay in process env.
const service = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/;
const publicField = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
const forbidden =
  /password|passphrase|secret|token|keymaterial|credential|privatekey|apikey|verifier|^otp$|^authorization$|^cookie$|^permissions?$|^userroles?$|^prototype$|^constructor$|^createdby$|^updatedby$|^archivedby$|^deletedby$/i;
const scope = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const managed = /^(iam|users?|roles?|auth|sessions?|admins?)$/i;
const optional = {
  enabled: false,
  topic: "",
  tenant: "",
  organization: "",
  timeoutMs: 3000,
  retries: 2,
  backoffMs: 100,
  breakerThreshold: 5,
  cooldownMs: 30000,
};
const allowed = [
  "id",
  "version",
  "source",
  "sourceModule",
  "trigger",
  "deliverAt",
  "transition",
  "receiptField",
  "auditReceipts",
  "clientCredentials",
  "afterDelivery",
  "compensates",
  "synchronize",
  "externalWebhook",
  "target",
  "targetModule",
  "protocol",
  "method",
  "path",
  "permission",
  "mappings",
  ...Object.keys(optional),
];
const env = (link) => (link.externalWebhook ? "KIMEPOP_EXTERNAL_" : "KIMEPOP_LINK_") + link.id.toUpperCase().replaceAll("-", "_");
const principal = (link) => "service:" + link.source + ":" + link.id;
const permits = (link, tenant, org) =>
  (tenant || "default") === (link.tenant || "default") && (org || "") === link.organization;
const valid = (rx, key) => typeof key === "string" && !/[\r\n]/.test(key) && rx.test(key);
const between = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
function kind(type) {
  if (["integer", "number", "boolean"].includes(type)) return type;
  if (
    [
      "string",
      "text",
      "email",
      "url",
      "uuid",
      "date",
      "datetime",
      "timestamp",
      "phone",
      "country",
      "time",
      "ref",
    ].includes(type)
  )
    return "string";
}
function requireContract(assertion, detail) {
  if (!assertion) throw new Error("Invalid integration contract. " + detail);
}
function defaults(raw, keys, values) {
  requireContract(
    raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      Object.keys(raw).every((key) => keys.includes(key) && raw[key] !== null),
    "Unexpected configuration.",
  );
  const normalized = { ...values };
  for (const key of keys) if (Object.hasOwn(raw, key) && raw[key] !== undefined) normalized[key] = raw[key];
  return normalized;
}
function contracts(data, {goCommands = false, dispatch = false} = {}) {
  const cfg = defaults(data, ["version", "service", "integrations"], {});
  requireContract(
    cfg.version === 1 && valid(service, cfg.service) && Array.isArray(cfg.integrations),
    "Select a service and version.",
  );
  const names = new Set(), queues = new Set();
  cfg.integrations = cfg.integrations.map((raw) => {
    const link = defaults(raw, goCommands ? [...allowed,"ordered"] : allowed, optional);
    requireContract(!Object.hasOwn(raw,"clientCredentials") || raw.clientCredentials === true, "Select client credentials or omit the setting.");
    requireContract(!Object.hasOwn(raw,"auditReceipts") || raw.auditReceipts === true, "Enable delivery receipts or omit the setting.");
    requireContract(link.receiptField===undefined || link.protocol==="rest" && typeof link.receiptField==="string" &&
      valid(/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/, link.receiptField) && !forbidden.test(link.receiptField.replaceAll("_","")) &&
      !/^(status|duplicate|success)$/i.test(link.receiptField), "Choose a public receipt field.");
    requireContract(!Object.hasOwn(raw,"afterDelivery") ||
      link.trigger === "create" && link.protocol !== "rest" &&
      valid(/^[A-Za-z][A-Za-z0-9_-]{0,127}@[1-9][0-9]{0,9}$/, link.afterDelivery),
      "Select an incoming contract for an asynchronous create.");
    const edge = link.transition;
    requireContract(!Object.hasOwn(raw,"compensates") || edge &&
      valid(/^[A-Za-z][A-Za-z0-9_-]{0,127}@[1-9][0-9]{0,9}$/,link.compensates),
      "Choose an original transition for this compensation.");
    requireContract(edge === undefined || link.trigger === "changeStatus" &&
      Array.isArray(edge) && edge.length === 2 && edge[0] !== edge[1] &&
      edge.every(status => valid(service,status)), "Choose a source status transition.");
    requireContract(link.deliverAt === undefined || link.protocol !== "rest" &&
      valid(/^(minute|hour|([01][0-9]|2[0-3]):[0-5][0-9])$/,link.deliverAt),
      "Choose a minute, hour or daily UTC time for events and webhooks.");
    requireContract(!Object.hasOwn(raw,"externalWebhook") || link.externalWebhook===true && link.protocol==="webhook",
      "Use a webhook for an external receiver.");
    requireContract(!Object.hasOwn(raw,"synchronize") || link.synchronize===true && link.ordered &&
      link.trigger==="create" && !link.afterDelivery,"Synchronization requires an ordered create event.");
    requireContract(link.ordered===undefined || link.ordered===true && link.protocol==="event","Ordering requires a Go event contract.");
    const {
      id,
      version,
      enabled,
      source,
      sourceModule,
      target,
      targetModule,
      trigger,
      protocol,
      method,
      path,
      permission,
      topic,
      tenant,
      organization,
      mappings,
    } = link;
    requireContract(
      valid(service, id) &&
        between(version, 1, 2147483647) &&
        typeof enabled === "boolean" &&
        !names.has(env({id})),
      "Expected a unique name and positive version.",
    );
    names.add(env({id}));
    requireContract(
      valid(service, source) && valid(service, target) && source !== target,
      "Select two different services.",
    );
    requireContract(
      typeof sourceModule === "string" &&
        typeof targetModule === "string" && targetModule.length <= 127 &&
        [...sourceModule.split("/"), ...targetModule.split("/")].every((key) => valid(service, key) && !managed.test(key)),
      "Choose a business module.",
    );
    requireContract(
      (["create", "update", "archive", "restore", "delete", "changeStatus"].includes(trigger) ||
        (goCommands && typeof trigger === "string" && /^action:[a-zA-Z][a-zA-Z0-9_-]{0,127}$/.test(trigger))) &&
        ["rest", "event", "webhook", "queue"].includes(protocol) &&
        method === "POST" &&
        valid(/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)+$/, path) &&
        path.length <= 512 &&
        valid(/^[a-zA-Z][a-zA-Z0-9_.-]*(?::[a-zA-Z0-9_.-]+)*:create$/, permission) &&
        permission.length <= 192,
      "Expected a create permission and collection POST route.",
    );
    if (protocol === "queue") {
      const name = source + "/" + topic;
      requireContract(topic && !queues.has(name), "Use a unique queue name on the sender.");
      queues.add(name);
    }
    requireContract(
      (protocol !== "event" || topic !== "") &&
        [topic, tenant, organization].every((key) => key === "" || valid(scope, key)),
      "Check the topic, tenant and organization.",
    );
    requireContract(
      between(link.timeoutMs, 50, 60000) &&
        between(link.retries, 0, 10) &&
        between(link.backoffMs, 10, 60000) &&
        between(link.breakerThreshold, 1, 1000) &&
        between(link.cooldownMs, 100, 3600000),
      "Check timeout, retry and circuit breaker limits.",
    );
    requireContract(
      Array.isArray(mappings) && between(mappings.length, 1, 256),
      "Include one to 256 public fields.",
    );
    const seen = new Set();
    link.mappings = mappings.map((item) => {
      const m = defaults(item, ["from", "to", "type", "transform", "required"], {
        required: false,
        transform: "copy",
      });
      requireContract(
        [m.from, m.to].every((key) => valid(publicField, key) && !forbidden.test(key.replaceAll("_", ""))),
        "Choose public field names.",
      );
      requireContract(
        typeof m.required === "boolean" &&
          !(link.synchronize && /^(sourcestream|sourcesequence)$/i.test(m.to)) &&
          !seen.has(m.to.toLowerCase()) &&
          kind(m.type) &&
          (m.transform === "copy" ||
            (kind(m.type) === "string" && ["trim", "lowercase", "uppercase"].includes(m.transform))),
        "Check mapping types, transforms and duplicate destinations.",
      );
      seen.add(m.to.toLowerCase());
      return m;
    });
    return link;
  });
  if (!dispatch) {
    const bindings = new Map(cfg.integrations.map(link => [link.id+"@"+link.version,link]));
    const actions = new Set();
    for (const link of cfg.integrations) {
      if (link.compensates) {
        const first = bindings.get(link.compensates);
        requireContract(first && !actions.has(link.compensates) && !first.compensates && first.externalWebhook===link.externalWebhook &&
          first.source===link.source && first.target===link.target && first.sourceModule===link.sourceModule &&
          first.transition?.[0]===link.transition[1] && permits(first,link.tenant,link.organization) &&
          (!link.enabled || first.enabled) && JSON.stringify(first.mappings)===JSON.stringify(link.mappings),
          "Check the original effect, version, status, owner, scope and mappings.");
        actions.add(link.compensates);
      }
      if (!link.afterDelivery || link.source !== cfg.service) continue;
      const before = bindings.get(link.afterDelivery);
      requireContract(before && !before.externalWebhook && !before.afterDelivery && before.target === link.source &&
        before.targetModule === link.sourceModule && (!link.enabled || before.enabled) &&
        permits(before,link.tenant,link.organization), "Check the incoming version, owner and scope.");
    }
  }
  return cfg;
}

// Persist a UTC due time in the original transaction. A restart never
// rounds the existing entry up to another period.
function firstSlot(slot, now) {
  if (!slot) return 0;
  if (slot === "minute" || slot === "hour") {
    const step = slot === "minute" ? 60000 : 3600000;
    return (Math.floor(now / step) + 1) * step;
  }
  const [hour, minute] = slot.split(":").map(Number);
  const next = new Date(now).setUTCHours(hour, minute, 0, 0);
  return next > now ? next : next + 86400000;
}

module.exports = { firstSlot, contracts, env, kind, permits, principal };
