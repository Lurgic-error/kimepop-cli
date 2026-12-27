// Use the generator's static migration contract. Neither a spec nor a model
// from the selected application is required or invoked in the host process.
const path = require("node:path");
const { createHash } = require("node:crypto");
const { normalizeEntityName } = require("../templates/core/utils/inflection");
const ledger = require("../templates/core/db/revisions");
const { revisions } = require("../commands/migrate");
const { checkedSnapshot } = require("./project");
const { maxRows, maxBytes } = require("./tenant-node-storage");
const { digest } = require("./settings");
const { UserError } = require("../utils/project");

const journal = "_tenant_operations";
const serviceRows = new Set([
  "_number_register",
  "_request_receipts",
  "_kp_request_budgets",
  "_deadline_checks",
  "_deadline_receipts",
  "_kp_link_effects",
  "_kp_link_outbox",
  "_kp_link_confirmed",
  "_kp_link_dead",
  "_kp_link_receipts",
  "_kp_link_metrics",
  "_kp_link_redrives",
]);
function fail() {
  throw new UserError("Check the isolated tenant, generated models, migration history and supported rows.");
}
function parse(value) {
  const obj = JSON.parse(value);
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || JSON.stringify(obj) !== value) fail();
  return obj;
}
function contract({ node: { root, record, fieldKey, stagingFieldFingerprint }, source }) {
  const { tenant, service, driver, purpose, issuer, audience } = record;
  const versions = revisions(root);
  const head = versions.at(-1);
  const { sources, files } = checkedSnapshot(root, source);
  if (
    !head ||
    head.project !== service ||
    head.driver !== driver ||
    head.contract !== ledger.signature(path.join(root, "src/modules")) ||
    Object.keys(head.fields).filter((key) => key.startsWith("module:")).length !== sources.size
  )
    fail();
  const models = new Map();
  let sealed = false;
  for (const [modulePath, { spec, rel }] of sources) {
    const { idField, camelSingular: collection } = normalizeEntityName(
      spec.name || path.posix.basename(modulePath),
      spec,
    );
    const entry = head.fields["module:" + modulePath];
    if (
      spec.iam ||
      entry?.base !== digest([idField, collection]) ||
      collection === "auditLog" ||
      !/^[a-zA-Z]\w{0,127}$/.test(collection) ||
      models.has(collection)
    )
      fail();
    const raw = require("../utils/spec").normalizeSpec(spec, { modulePath });
    const generated = {
      ...require("../utils/modulePaths").withPaths(raw, modulePath.split("/").length - 1),
      modulePath,
    };
    for (const [name, generate] of [
      ["schema", require("../generators/schema").generateSchema],
      ["fieldRules", require("../generators/fieldRules").generateFieldRules],
    ]) {
      const file = path.posix.join(path.posix.dirname(rel), "_generated", name + ".js");
      if (
        !files
          .get(file)
          ?.data.toString("utf8")
          .replace(/\r\n/g, "\n")
          .trim()
          .endsWith(generate(generated).trim())
      )
        fail();
    }
    const external = [];
    for (const f of raw.persistedFields) {
      if (f.type === "encrypted") sealed = true;
      if (["attachment", "file", "image", "document"].includes(f.type)) external.push(f.name);
    }
    models.set(collection, { idField, external });
  }
  if (!sealed && stagingFieldFingerprint) fail();
  if (
    sealed &&
    (!fieldKey ||
      !/^[A-Za-z0-9+/]{43}=$/.test(fieldKey) ||
      Buffer.from(fieldKey, "base64").toString("base64") !== fieldKey)
  )
    fail();
  const expected = sealed
    ? stagingFieldFingerprint || createHash("sha256").update(Buffer.from(fieldKey, "base64")).digest("hex")
    : null;
  return {
    models,
    tenant,
    purpose,
    versions,
    // Authenticate the separately held key fingerprint. Never copy,
    // replace or decrypt the receiving host's field key or ciphertext.
    scope: [service, tenant, driver, issuer, audience, purpose, head.version, head.hash, expected],
  };
}

function split(data, model) {
  const events = new Map(),
    history = [],
    rows = [];
  let control = false;
  for (const row of data) {
    const [name, key, payload] = row;
    if (name === ledger.sqlBucket) {
      const entry = parse(payload);
      if (entry._id !== key) fail();
      history.push(entry);
    } else if (name === "_control") {
      if (control || key !== "write" || payload !== "1") fail();
      control = true;
    } else if (name === journal) {
      const event = parse(payload);
      if (event.id !== key || !["tenant-export", "tenant-import"].includes(event.action)) fail();
      events.set(key, event);
    } else rows.push(row);
  }
  const [service, , driver] = model.scope;
  const applied = ledger.read(history, service, driver);
  if (
    !control ||
    applied.length !== model.versions.length ||
    applied.some(
      (event, i) =>
        event.checksum !== model.versions[i].hash || event.contract !== model.versions[i].contract,
    )
  )
    fail();
  return { rows, events, history: digest(history) };
}

function checkScope(value, model) {
  if (!value || typeof value !== "object") return;
  for (const [key, source] of [
    ["tenant", model.tenant],
    ["tenantId", model.tenant],
    ["tenant_id", model.tenant],
    ["kpTenant", model.tenant],
    ["servicePurpose", model.purpose],
    ["service_purpose", model.purpose],
    ["kpPurpose", model.purpose],
  ])
    if (Object.hasOwn(value, key) && value[key] !== source) fail();
}

function counts(rows, model) {
  if (!Array.isArray(rows) || rows.length > maxRows) fail();
  const unique = new Set();
  let bytes = 0,
    records = 0,
    audits = 0,
    outbox = 0;
  for (const row of rows) {
    if (
      !Array.isArray(row) ||
      row.length !== 3 ||
      !row.every((s) => typeof s === "string" && s.length && !s.includes("\0"))
    )
      fail();
    const [name, key, payload] = row;
    bytes += Buffer.byteLength(name) + Buffer.byteLength(key) + Buffer.byteLength(payload);
    const pair = name + "\0" + key;
    if (key.length > 64 || bytes > maxBytes || unique.has(pair)) fail();
    unique.add(pair);
    if (["_sequences", "_sequence_start"].includes(name)) {
      if (!/^[1-9][0-9]*$/.test(payload) || !Number.isSafeInteger(Number(payload))) fail();
      continue;
    }
    const data = parse(payload);
    for (const value of [data, data.actor, data.createdBy, data.lastModifiedBy, data.claims])
      checkScope(value, model);
    if (serviceRows.has(name)) {
      if (name === "_kp_link_outbox") outbox++;
      continue;
    }
    if (data._id !== key) fail();
    if (name === "auditLog") {
      if (!data.auditId || !data.action || !data.entityType || !Number.isFinite(Date.parse(data.occurredAt)))
        fail();
      audits++;
      continue;
    }
    const rule = model.models.get(name);
    if (!rule || typeof data[rule.idField] !== "string" || !data[rule.idField]) fail();
    if (rule.external.some((key) => data[key] != null && !(Array.isArray(data[key]) && !data[key].length)))
      throw new UserError(
        "This tenant references external files. Use a backup that includes the file store.",
      );
    records++;
  }
  const head = model.versions.at(-1);
  return {
    version: head.version,
    checksum: head.hash,
    tables: 1,
    rows: rows.length,
    records,
    audits,
    files: 0,
    outbox,
  };
}

module.exports = { contract, split, counts, journal };
