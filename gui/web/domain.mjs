// Public, data-only subset of the domain spec. Never interpret an uploaded
// expression, read a local file, or accept arbitrary source properties.
import fieldValues from "../../templates/core/utils/fieldValues.js";

export const operations = [
  "find",
  "list",
  "create",
  "update",
  "archive",
  "restore",
  "delete",
  "changeStatus",
];
export const permissionOf = (name) =>
  ["find", "list"].includes(name) ? "read" : name === "unarchive" ? "restore" : name;
export const defaultOperations = (mod) =>
  operations.filter((name) => name !== "changeStatus" || mod.statuses.length);
export const transitionsFor = (m) =>
  m.behavior?.transitions ??
  Object.fromEntries(m.statuses.map((s) => [s, m.statuses.filter((to) => s !== to)]));
export const arithmetic = {
  add: "Add",
  subtract: "Subtract",
  multiply: "Multiply",
  divide: "Divide",
  basisPoints: "Ratio in basis points",
  countShare: "Count share in basis points",
  tierCharge: "Tiered charge",
  sum: "Sum a list",
  if: "Choose by condition",
  addDays: "Add days",
};
export const roundings = { exact: "Exact", halfEven: "Half even", halfUp: "Half up", truncate: "Truncate" };
export const slug = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
export const permissionName = /^[a-zA-Z][a-zA-Z0-9_.-]*(?::[a-zA-Z0-9_.-]+)+$/;
const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const only = (obj, keys) => object(obj) && Object.keys(obj).every((k) => keys.includes(k));
const known = (a, values) =>
  Array.isArray(a) && new Set(a).size === a.length && a.every((k) => values.includes(k));
const segment = (s) =>
  typeof s === "string" &&
  /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s) &&
  s.length <= 63 &&
  !["bulk", "lookup", "status", "archive", "restore", "constructor", "prototype"].includes(s);
const assert = (test, reason) => {
  if (!test) throw Error(reason);
};
const allowed = (f) =>
  f &&
  !f.parent &&
  !f.internal &&
  !f.inputOnly &&
  !f.readPermission &&
  !f.writePermission &&
  !f.mask &&
  !f.classification &&
  !f.visibleWhen &&
  !f.options?.visibleWhen &&
  !f.copyOf;
const queryCredential =
  /password|credential|token|secret|authorization|privatekey|api[_-]?key|otp|passkey|recoverycodes|mfakey|deliverykey|sessioncookie|^_/i;

// Both generators expose these routes. The list is shared by the
// route editor, grant review and project report. No role is granted here.
export function documentOperations(m) {
  const b = m.behavior || {};
  const result = [];
  const add = (name, method, path) => result.push({ name, method, path });
  if (b.exportFields?.length) add("export", "GET", "/export");
  if (b.publication) {
    add("publish", "PATCH", "/{id}/publish");
    add("unpublish", "PATCH", "/{id}/unpublish");
  }
  if (b.unarchive) add("unarchive", "PATCH", "/{id}/unarchive");
  if (b.files) {
    add("uploadFile", "POST", "/{id}/files");
    add("listFiles", "GET", "/{id}/files");
    add("downloadFile", "GET", "/{id}/files/{attachmentKey}");
    add("deleteFile", "DELETE", "/{id}/files/{attachmentKey}");
  }
  return result;
}

export const documentColumn = (f, m) =>
  allowed(f) && (!f.options || allowed(f.options)) &&
  !queryCredential.test(f.name) && !f.array && f.inList !== false && f.options?.inList !== false &&
  !m.lockedColumns?.includes(f.name) && !m.lockedIndexes?.includes(f.name) &&
  !m.behavior?.contextPolicy?.fields?.[f.name] && !m.behavior?.computed?.[f.name]?.virtual &&
  !["actor", "attachment", "json", "object", "document", "file", "image", "polymorphicRef",
    "geometry", "money", "quantity", "dateRange", "address", "coordinates", "localizedText",
    "encrypted", "secret"].includes(f.type);

// Keep Node publication commands in their canonical authored-spec form.
// The generator derives PATCH, the route name and the separate grants.
export const nodePublicationActions = () => ({
  publish: { from: ["draft"], to: "published", event: "PUBLISHED" },
  unpublish: { from: ["published"], to: "draft", event: "UNPUBLISHED" },
});

export function validateDocumentOperations(m, driver) {
  const b = m.behavior;
  const flags = ["files", "publication", "unarchive"];
  if (b.exportFields === undefined && !flags.some(k => b[k] !== undefined)) return;
  assert(!driver || /^(go|node):/.test(driver), "Document routes require a Go or Node.js service.");
  assert(!m.iam && m.domain !== "iam", "Keep document routes outside IAM.");
  assert(flags.every(k => b[k] === undefined || b[k] === true), "Enable document options with true or omit them.");
  const ops = b.actions || defaultOperations(m);
  if (driver?.startsWith("node:")) {
    assert(!/^(iam|users?|sessions?|roles?|permissions?|auth)$/i.test(m.name?.split("/").at(-1)),
      "Keep document routes outside IAM.");
    assert(!b.files || !m.fields.some(f => ["file", "image", "document"].includes(f.type)),
      "This module uses externally granted file references. Keep record uploads in a separate module.");
    assert(!b.publication || b.recordScope !== "creator",
      "Creator-only access does not support publication commands.");
    assert(!b.publication || !m.fields.some(f=>f.mode==="sync" || f.options?.mode==="sync"),
      "Keep synchronized copies outside published records.");
    assert(!b.publication || !Object.values(b.customActions || {}).some(a =>
      [a.to].flat().some(status=>["published","draft"].includes(status)) ||
      ["PUBLISHED","UNPUBLISHED"].includes(a.event)),
      "Keep publishing and unpublishing under their own commands.");
  }
  if (b.files) assert(ops.includes("find"), "Enable Find before adding record files.");
  if (b.unarchive) assert(ops.includes("restore"), "Enable Restore before adding an unarchive alias.");
  if (b.exportFields !== undefined) {
    assert(ops.includes("list"), "Enable List before adding CSV export.");
    assert(known(b.exportFields, m.fields.filter(f => documentColumn(f, m)).map(f => f.name)) && b.exportFields.length,
      "Choose at least one column for export. Use each public scalar field once.");
  }
  if (b.publication) {
    assert(m.statuses[0] === "draft" && (!b.initialStatus || b.initialStatus === "draft") &&
      m.statuses.includes("published"), "Start with draft and include published in the workflow.");
    const transitions = transitionsFor(m);
    assert(transitions.draft?.includes("published") && transitions.published?.includes("draft"),
      "Allow both draft to published and published to draft transitions.");
    assert(Object.keys(b.customActions || {}).length <= 30, "Leave space for publish and unpublish actions.");
  }
  for (const {name, method, path} of documentOperations(m)) {
    assert(!Object.hasOwn(b.customActions || {}, name) && !Object.values(b.customActions || {}).some(
      a => a?.method === method && path === (a.target === "query" || a.target === "collection" ? "/" : "/{id}/") + a.path
    ), "An existing action uses " + name + ". Keep it or choose different document routes.");
  }
}
// Non-record handlers return a public data object. The editor can narrow
// the response contract without importing handler code or field defaults.
export const responseTypes = [
  "string",
  "text",
  "integer",
  "number",
  "boolean",
  "email",
  "dateOnly",
  "timestamp",
  "uuid",
  "phone",
  "url",
];
export const restrictedResponseFields = (fields) => fields.filter((f) => !allowed(f)).map((f) => f.name);
export function responseShape(shape, entity, excluded = []) {
  assert(
    object(shape) && Object.keys(shape).length >= 1 && Object.keys(shape).length <= 16,
    "Define 1 to 16 response fields.",
  );
  return Object.fromEntries(
    Object.entries(shape).map(([name, decl]) => {
      assert(
        /^[a-z][a-zA-Z0-9]{0,62}$/.test(name) &&
          !queryCredential.test(name) &&
          !excluded.includes(name) &&
          !(name in Object.prototype) &&
          !["prototype", "toJSON", "id", "status", "isArchived", entity + "Id"].includes(name),
        "Use public, camelCase response names without reserved keys.",
      );
      const field =
        typeof decl === "string" ? { type: decl.replace(/!$/, ""), required: decl.endsWith("!") } : decl;
      assert(
        only(field, ["type", "required"]) &&
          responseTypes.includes(field.type) &&
          (field.required === undefined || typeof field.required === "boolean"),
        "Choose a supported scalar response type for " + name + ".",
      );
      return [name, { type: field.type, ...(field.required ? { required: true } : {}) }];
    }),
  );
}
const queryFilterTypes = ["string", "enum", "boolean"];
const queryColumnTypes = [
  ...queryFilterTypes,
  "integer",
  "number",
  "decimal",
  "date",
  "dateOnly",
  "timestamp",
  "uuid",
];
export const queryField = (f, kind, m) =>
  allowed(f) &&
  !queryCredential.test(f.name) &&
  !f.array &&
  f.inList !== false &&
  f.options?.inList !== false &&
  !m?.lockedIndexes?.includes(f.name) &&
  !m?.lockedColumns?.includes(f.name) &&
  (kind === "filters"
    ? queryFilterTypes.includes(f.type) &&
      f.filterable !== false &&
      f.options?.filterable !== false &&
      !m?.lockedFilters?.includes(f.name)
    : queryColumnTypes.includes(f.type));

// Both --module-options and source specs call this validator. Aliases are
// wire keys only. A request cannot provide a field name or a DB operator.
export function projectionInput(projection, fields, operations, m) {
  assert(operations.includes("list"), "Enable the List endpoint before adding a record query.");
  assert(
    only(projection, ["filters", "columns", "limit"]) &&
      Number.isInteger(projection.limit) &&
      projection.limit >= 1 &&
      projection.limit <= 50,
    "Set a record query limit from 1 to 50.",
  );
  const input = {};
  for (const kind of ["filters", "columns"]) {
    const map = projection[kind],
      max = kind === "filters" ? 4 : 8;
    assert(
      object(map) && Object.keys(map).length >= 1 && Object.keys(map).length <= max,
      "Choose 1 to " + max + " record query " + kind + ".",
    );
    const seen = new Set();
    for (const [alias, key] of Object.entries(map)) {
      assert(
        /^[a-z][a-zA-Z0-9]{0,62}$/.test(alias) &&
          !queryCredential.test(alias) &&
          !(alias in Object.prototype) &&
          ![
            "prototype",
            "id",
            "status",
            "isArchived",
            "createdAt",
            "createdBy",
            "archiveReason",
            "archivedBy",
            "archivedAt",
            "lastModifiedAt",
            "lastModifiedBy",
            "version",
            "metadata",
          ].includes(alias) &&
          alias !== (m?.name || "").split("/").at(-1) + "Id",
        "Use camelCase aliases without credentials or system field names.",
      );
      const f = fields.get(key);
      assert(
        !seen.has(key) && queryField(f, kind, m),
        "Choose distinct, public, scalar fields for record query " + kind + ".",
      );
      seen.add(key);
      if (kind === "filters") {
        input[alias] =
          f.type === "string"
            ? { type: "string", required: true, maxLength: 180 }
            : {
                type: "enum",
                required: true,
                values: f.type === "boolean" ? ["true", "false"] : f.values || f.arg?.split(","),
              };
      }
    }
  }
  return input;
}

const indexTypes = [
  "string",
  "text",
  "enum",
  "integer",
  "number",
  "boolean",
  "date",
  "dateOnly",
  "timestamp",
  "decimal",
  "percentage",
  "ref",
  "uuid",
  "email",
  "phone",
  "url",
  "bigInteger",
];
export const indexable = (f, m) =>
  allowed(f) &&
  !f.array &&
  indexTypes.includes(f.type) &&
  !(Array.isArray(m?.lockedIndexes) && m.lockedIndexes.includes(f.name));

// The project map and host catalog use the same public-key projection.
export const publicIndexField = (f, m, projected) =>
  indexable(f, m) && !f.sensitive && !f.options?.sensitive && f.inList !== false &&
  f.options?.inList !== false && !m.lockedColumns?.includes(f.name) &&
  !projected?.options?.sensitive && !queryCredential.test(f.name.replaceAll("_","")) &&
  !/passphrase|cookie|keymaterial|verifier|sensitive|encrypted/i.test(f.name);

// Only declaration metadata belongs to the project map. Never drop one private
// column from a compound index and misrepresent the remaining columns as a key.
export function impactIndexes(m, projected) {
  if (!m || m.domain === "iam" || m.iam || m.lockedViews?.includes("indexes") || m.behavior?.contextPolicy || m.accessRules?.length ||
      m.name.split("/").some(name => /^(?:iam|users?|roles?|permissions?|sessions?|accounts?|credentials?|auth(?:entication)?)$/i.test(name)))
    return [];
  const indexed = [];
  const names = new Set();
  for (const [i, f] of (m.fields || []).entries()) {
    if (!publicIndexField(f, m, projected?.[i])) continue;
    names.add(f.name);
    if (f.options?.index || f.options?.unique)
      indexed.push({ fields: { [f.name]: 1 }, unique: !!f.options.unique, origin: "field" });
  }
  for (const index of m.behavior?.indexes || []) {
    const fields = Object.entries(index.fields || {});
    if (fields.length && fields.every(([name, order]) => names.has(name) && [1, -1].includes(order)))
      indexed.push({ fields: Object.fromEntries(fields), unique: !!index.options?.unique, origin: "index" });
  }
  return indexed;
}
// These document stores use a separate, reviewed physical index lifecycle.
export function managedIndexes(driver) {
  return ["go:mysql", "go:mongodb", "node:postgres", "node:mysql", "node:sqlite"].includes(driver);
}
export function indexSupport(driver) {
  if (!driver || ["go:postgres", "go:sqlite", "node:mongodb"].includes(driver)) return "native";
  if (managedIndexes(driver)) return "native";
  return "unsupported";
}
export const rateCurrencies = ["USD","EUR","GBP","KES","TZS","UGX"];
export const billingUnits = ["item","hour","kg","request","worker"];
function validOrigin(rate) {
  const cited = (value) => typeof value === "string" && /^[\p{L}\p{N}][\p{L}\p{N} ._()/\-]{0,95}$/u.test(value);
  if (rate.origin === "external") return cited(rate.authority) && cited(rate.reference);
  return (rate.origin === undefined || rate.origin === "fictional") &&
    rate.authority === undefined && rate.reference === undefined;
}

function validateRate(rate) {
  assert(only(rate, ["currency","unit","effective","bands","tolerance","origin","authority","reference"]) && rateCurrencies.includes(rate.currency) &&
    billingUnits.includes(rate.unit), "Choose a supported currency and billing unit.");
  assert(validOrigin(rate), "For external approval, provide the authority and document reference. Use letters, numbers, spaces or . _ ( ) / -.");
  const date = new Date(rate.effective + "T00:00:00Z");
  assert(typeof rate.effective==="string" && !rate.effective.startsWith("0000") && Number.isFinite(date.valueOf()) &&
    date.toISOString().slice(0,10)===rate.effective, "Use a valid effective date in YYYY-MM-DD format.");
  assert(Array.isArray(rate.bands) && rate.bands.length>0 && rate.bands.length<=24, "Choose one to 24 tiers.");
  if (rate.tolerance !== undefined) {
    assert(typeof rate.tolerance === "string" && /^(0|[1-9][0-9]{0,17})(\.[0-9]{1,8})?$/.test(rate.tolerance),
      "Enter a nonnegative allowed difference with up to eight decimal places.");
  }
  let last = -1n;
  for(const band of rate.bands){
    assert(only(band,["from","bps"]) && typeof band.from==="string" && /^(0|[1-9][0-9]{0,17})(\.[0-9]{1,8})?$/.test(band.from),
      "Use nonnegative tier minimums with at most eight decimal places.");
    const [units, fraction=""] = band.from.split(".");
    const scaled = BigInt(units+fraction.padEnd(8,"0"));
    assert((last>=0n||scaled===0n)&&scaled>last, "Enter increasing minimums starting at zero.");
    assert(Number.isInteger(band.bps)&&band.bps>=0&&band.bps<=10000, "Use whole rates from 0 to 10,000 basis points.");
    last=scaled;
  }
}
// Decimal coefficients stay integral through tier selection and rounding.
export function rateExample(rate, amount, rounding, precision, scale) {
  validateRate(rate);
  assert(typeof amount === "string" && /^(0|[1-9][0-9]{0,37})(\.[0-9]{1,37})?$/.test(amount) &&
    amount.replace(".", "").length <= 38, "Use a nonnegative decimal amount.");
  assert(Number.isInteger(precision) && precision > 0 && precision <= 38 &&
    Number.isInteger(scale) && scale >= 0 && scale < precision, "Check result precision and decimal places.");
  assert(Object.hasOwn(roundings, rounding), "Choose how to round the result.");
  const pow = n => 10n ** BigInt(n);
  const coeff = s => BigInt(s.replace(".", ""));
  const places = s => s.split(".")[1]?.length || 0;
  const display = (n, digits) => {
    const s = String(n).padStart(digits + 1, "0");
    return digits ? s.slice(0, -digits) + "." + s.slice(-digits) : s;
  };
  const band = rate.bands.findLast(b =>
    coeff(b.from) * pow(places(amount)) <= coeff(amount) * pow(places(b.from)));
  const raw = coeff(amount) * BigInt(band.bps);
  const divisor = pow(places(amount) + 4);
  const scaled = raw * pow(scale);
  let units = scaled / divisor;
  const rest = scaled % divisor;
  assert(!rest || rounding !== "exact", "Choose a rounding mode or increase decimal places.");
  if (rounding !== "truncate" && (2n * rest > divisor ||
      (2n * rest === divisor && (rounding === "halfUp" || units % 2n)))) units++;
  assert(units < pow(precision), "Result exceeds field precision.");
  return { minimum: band.from, bps: band.bps,
    exact: display(raw, places(amount) + 4).replace(/0+$/, "").replace(/\.$/, ""),
    result: display(units, scale) };
}

export function operands(op, i) {
  if (op==="tierCharge") return i === 1 || i === 2 ? ["string","enum"] : ["decimal"];
  if (op==="countShare") return ["integer"];
  if (op === "if" && i === 0) return ["boolean"];
  if (op === "addDays") return i ? ["integer"] : ["dateOnly"];
  return ["integer", "decimal", "percentage"];
}
export const arity = (op) => (op === "sum" ? 1 : ["if","tierCharge"].includes(op) ? 3 : 2);
export function formulaSource(f, m) {
  return allowed(f) && !m?.lockedIndexes?.includes(f.name);
}
export function formulaTarget(f, m) {
  return (
    formulaSource(f, m) &&
    !m?.lockedAssignments?.includes(f.name) &&
    !f.array &&
    f.default === undefined &&
    f.options?.default === undefined &&
    !f.options?.dynamicDefault &&
    !f.dynamicDefault &&
    !f.immutable &&
    !f.validator &&
    f.updatable !== false &&
    f.options?.updatable !== false
  );
}
export function orderedFormulas(fields, computed = {}, m) {
  assert(Object.keys(computed).length <= 64, "Choose up to 64 calculated fields.");
  const ordered = [],
    active = new Set(),
    done = new Set();
  const visit = (name) => {
    assert(!active.has(name), "Formula cycle at " + name + ". Choose an independent input.");
    if (done.has(name)) return;
    const f = fields.get(name),
      c = computed[name];
    assert(
      formulaTarget(f, m) &&
        only(c, ["op", "args", "rounding", "version", ...(c?.op==="tierCharge"?["rate"]:[])]) &&
        Object.hasOwn(arithmetic, c.op) &&
        Object.hasOwn(roundings, c.rounding || "exact") &&
        Number.isSafeInteger(c.version) &&
        c.version > 0 &&
        Array.isArray(c.args) &&
        c.args.length === arity(c.op) + (c.op==="tierCharge" && c.rate?.tolerance !== undefined ? 1 : 0) &&
        f.type === (c.op === "addDays" ? "dateOnly" : "decimal"),
      "Check the formula and output type for " + name + ".",
    );
    if (c.op==="tierCharge"){
      validateRate(c.rate);
      assert(c.args[0]!==c.args[3] && c.args[1]!==c.args[2] && !c.args.some(a=>Object.hasOwn(computed,a)), "Use distinct currency and unit fields and direct inputs.");
    }
    active.add(name);
    c.args.forEach((input, i) => {
      const other = fields.get(input);
      assert(
        formulaSource(other, m) &&
          !!other.array === (c.op === "sum") &&
          operands(c.op, i).includes(other.type),
        "Choose a compatible operand for " + name + ".",
      );
      if (Object.hasOwn(computed, input)) visit(input);
    });
    active.delete(name);
    done.add(name);
    ordered.push(name);
  };
  Object.keys(computed).forEach(visit);
  return ordered;
}

// Action expressions are a closed, data-only vocabulary. Derive request
// types from writable public fields to prevent type and access drift.
const actionTypes = [
  "string",
  "enum",
  "text",
  "number",
  "integer",
  "boolean",
  "date",
  "dateOnly",
  "timestamp",
  "email",
  "phone",
  "url",
  "uuid",
];
export function assignable(f, behavior) {
  return (
    allowed(f) &&
    !f.array &&
    !f.immutable &&
    !f.computed &&
    !f.mutableWhen &&
    !f.requiredWhen &&
    f.updatable !== false &&
    f.options?.updatable !== false &&
    !Object.hasOwn(behavior?.computed || {}, f.name) &&
    !["status", "version", "createdAt", "lastModifiedAt", "createdBy", "lastModifiedBy"].includes(f.name) &&
    actionTypes.includes(f.type)
  );
}
function validateAssignments(m, a, fields) {
  const inputs = a.input === undefined ? {} : a.input,
    writes = a.set === undefined ? {} : a.set;
  assert(
    object(inputs) && object(writes) && Object.keys(writes).length <= 16,
    "Choose up to 16 assignments.",
  );
  const used = new Set();
  for (const [key, expr] of Object.entries(writes)) {
    const field = fields.get(key);
    assert(
      assignable(field, m.behavior) &&
        (!m.lockedAssignments || (Array.isArray(m.lockedAssignments) && !m.lockedAssignments.includes(key))),
      "Use a writable field for " + key + ".",
    );
    const options = field.type === "enum" ? field.arg?.split(",") || field.values : undefined;
    if (field.type === "enum")
      assert(
        Array.isArray(options) &&
          options.length &&
          options.every((v) => typeof v === "string" && /^[A-Za-z0-9_]+$/.test(v)),
        "Use declared enum options for " + key + ".",
      );
    if (typeof expr === "string" && expr.startsWith("input.")) {
      const source = expr.slice(6),
        declared = inputs[source];
      assert(
        /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(source) &&
          !(source in Object.prototype) &&
          ![
            "id",
            "status",
            "version",
            "actor",
            "metadata",
            "prototype",
            (m.name || "").split("/").at(-1) + "Id",
          ].includes(source),
        "Choose a valid input name for " + key + ".",
      );
      assert(
        Object.hasOwn(inputs, source) &&
          only(declared, options ? ["type", "required", "values"] : ["type", "required"]) &&
          (!options ||
            (Array.isArray(declared.values) &&
              declared.values.length === options.length &&
              options.every((v, i) => v === declared.values[i]))) &&
          declared.required === true &&
          declared.type === field.type,
        "Use a required " + field.type + " input for " + key + ".",
      );
      used.add(source);
    } else if (options) {
      assert(
        only(expr, ["literal"]) && options.includes(expr.literal),
        "Choose a declared value for " + key + ".",
      );
    } else if (expr === "now") assert(field.type === "date", "Current time requires a date field.");
    else if (field.type === "boolean") assert(typeof expr === "boolean", "Choose true or false.");
    else {
      const rules = field.options || field;
      assert(
        ["number", "integer"].includes(field.type) &&
          Number.isFinite(expr) &&
          Math.abs(expr) <= Number.MAX_SAFE_INTEGER &&
          (field.type === "number" || Number.isInteger(expr)) &&
          !(expr < rules.min || expr > rules.max),
        "Enter a valid constant for " + key + ".",
      );
    }
  }
  assert(
    Object.keys(inputs).every((k) => used.has(k)),
    "Each input must be assigned to a field.",
  );
}
// An action-owned destination can only be entered by a declared action.
// Voiding a reserved number is final, so an issue path must avoid that state.
export function workflowReachable(m, stopAt) {
  const b = m.behavior || {},
    edges = transitionsFor(m),
    actions = Object.values(b.customActions || {});
  const generic = !b.actions || b.actions.includes("changeStatus");
  const seen = new Set([b.initialStatus || m.statuses[0]]);
  for (const from of seen) {
    if (from === "archived" || from === stopAt) continue;
    for (const to of edges[from] || []) {
      const owners = actions.filter((a) => a.to?.includes(to));
      if (owners.length ? owners.some((a) => !a.from?.length || a.from.includes(from)) : generic) seen.add(to);
    }
  }
  return seen;
}

// Workflow guards only inspect public, stored facts from their own record.
// The same check runs for GUI drafts, staged edits and hand-written Node specs.
const factTypes = [
  "string",
  "text",
  "uuid",
  "enum",
  "date",
  "dateOnly",
  "timestamp",
  "boolean",
  "integer",
  "number",
  "decimal",
  "percentage",
];
const quantities = ["integer", "number", "decimal", "percentage"];
const dates = ["date", "dateOnly", "timestamp"];
export function workflowFields(m) {
  return m.fields.filter(
    (f) =>
      allowed(f) &&
      !m.lockedIndexes?.includes(f.name) &&
      !queryCredential.test(f.name) &&
      !f.computed?.virtual &&
      factTypes.includes(f.type),
  );
}
// Only comparison operands can reference trusted context. Evidence, stored
// fixtures and required-field guards continue to use real module fields.
function relatedField(m, f, driver) {
  const target = f.arg || f.to;
  if (f.type !== "ref" || !target || f.array || !allowed(f) ||
      f.check === false || f.options?.check === false || f.externalContract || f.computed ||
      m.lockedIndexes?.includes(f.name) || queryCredential.test(f.name)) return false;
  if (!driver?.startsWith("node:")) return true;
  // A child needs a parent scope. A hierarchy or a copy has its own
  // resolution policy, which must not supply a workflow operand.
  const options = f.options || f;
  return m.domain !== "iam" && !m.iam && !m.name?.includes("/") && typeof target === "string" &&
    !target.includes("/") && !/^(?:iam|users?|sessions?|roles?|permissions?|auth)$/i.test(target) &&
    !options.copy && !options.hierarchyDepth && !options.externalContract && !options.authorizeLink;
}

// Call only after validation has bounded the policy tree. The designer and
// compiler check the destination in the service that owns this definition.
export function workflowRelatedFields(policy) {
  const used = new Set();
  function visit(c) {
    if (c.not) return visit(c.not);
    if (c.all || c.any) return (c.all || c.any).forEach(visit);
    for (const key of [c.field, c.compareField, c.withField]) {
      if (key?.startsWith("@related.")) used.add(key.slice("@related.".length, -".status".length));
    }
  }
  for (const rule of policy?.rules || []) visit(rule.condition);
  return used;
}

function relatedTargetIssue(target) {
  const actions = target?.behavior?.actions || target?.actions;
  if (!target || target.domain === "iam" || target.iam || (actions && !actions.includes("find")))
    return "Related status needs a local business module with Find enabled.";
  if (!target.statuses?.length) return "Related status needs a module with at least one status.";
}

export function validateRelatedTarget(target) {
  const issue = relatedTargetIssue(target);
  assert(!issue, issue);
}

export function workflowRuleFields(m, driver, design) {
  const stored = workflowFields(m);
  const context = (name, title) => ({ name, title, type: "string" });
  const targets = design && driver?.startsWith("node:") ?
    new Map(design.modules.filter(target => (target.service || design.name) === (m.service || design.name))
      .map(target => [target.name, target])) : null;
  return [
    ...stored,
    context("@command.action", "Command name"),
    context("@actor.userId", "Actor ID"),
    context("@actor.principalType", "Actor type"),
    context("@actor.organizationId", "Actor organization ID"),
    context("@previous.status", "Previous status"),
    ...m.fields.filter(f => relatedField(m, f, driver) && (!targets || !relatedTargetIssue(targets.get(f.arg || f.to))))
      .map(f => context("@related." + f.name + ".status", "Related " + f.name + " status")),
    ...stored.map(f => ({ ...f, name: "@previous." + f.name, title: "Previous " + f.name })),
    ...stored.filter(f => !f.computed).map(f => ({ ...f, name: "@input." + f.name, title: "Input " + f.name })),
  ];
}
const validDay = (v) =>
  typeof v === "string" &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  v.slice(0, 4) !== "0000" &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
const policyPermission = (v) => typeof v === "string" && v.length <= 128 && permissionName.test(v);
const reservedClaimPermission = /^(?:users?|roles?|sessions?|auth|iam|admins?|console|constructor|prototype):|^workflow:(?:assign|human|migrate)$/i;
// Local role attestations share a namespace with IAM role administration.
const reservedClaimRole = /^(?:create|read|readAll|update|archive|restore|delete|changeStatus|export)$/i;
const decisionGrant = name => typeof name === "string" &&
  /^[A-Za-z][A-Za-z0-9_]{0,62}:[A-Za-z][A-Za-z0-9_]{0,62}$/.test(name) &&
  !reservedClaimPermission.test(name) &&
  !/^(workflow|purpose|system|tenant|organization|service|hasownproperty|isprototypeof|propertyisenumerable|tostring|tolocalestring|valueof):/i.test(name);
export const recoveryKinds = ["perform", "reportFailure", "compensate"];
export const decisionKinds = ["reject", "resubmit", "withdraw", "cancel", "reopen", "record", ...recoveryKinds];
export const creatorDecision = decision => ["withdraw", "resubmit"].includes(decision);
export const decisionLabels = {
  reject: "Reject", resubmit: "Resubmit", withdraw: "Withdraw", cancel: "Cancel record", reopen: "Reopen",
  perform: "Perform step", reportFailure: "Report failure", compensate: "Compensate locally",
  record: "Record decision",
};

// These are available names, never assignments. Only a local IAM provider
// may catalogue a role attestation. It cannot cross a consumer boundary.
export function reviewerGrants(policy) {
  const names = new Set();
  for (const g of policy?.guards || []) {
    if (g.unlessRule && decisionGrant(g.extraPermission)) names.add(g.extraPermission);
    if (!g.claimMinutes && !decisionKinds.includes(g.decision)) {
      if (g.withinMinutes > 0 && decisionGrant(g.escalation)) names.add(g.escalation);
      continue;
    }
    names.add("workflow:human");
    if (g.claimMinutes) names.add("workflow:assign");
    if (policy.migrateFrom !== undefined) names.add("workflow:migrate");
    if (g.role) names.add("role:" + g.role);
    for (const key of [g.permission, g.escalation, ...(g.reviewers || []).map(r => r.permission)])
      if (key && (!g.decision || decisionGrant(key))) names.add(key);
  }
  return [...names].sort();
}
export function consumerReviewGrants(policy) {
  const names = reviewerGrants(policy);
  for (const p of names) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,62}:[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(p) ||
        /^(users?|roles?|sessions?|auth|iam|admins?|constructor|prototype|hasownproperty|isprototypeof|propertyisenumerable|tostring|tolocalestring|valueof):/i.test(p))
      throw Error("For a separate issuer, set a review permission such as review:finance. Clear the named role and use business grants only.");
  }
  return names;
}
const validId = (v) =>
  typeof v === "string" &&
  /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(v) &&
  !(v in Object.prototype) &&
  v !== "prototype";
const literal = (v, type) => {
  if (typeof v !== "string" || v.length > 256 || !v.trim() || /[\u0000-\u001f]/.test(v)) return false;
  if (type === "boolean") return v === "true" || v === "false";
  if (type === "integer") return /^-?\d{1,38}$/.test(v);
  if (quantities.includes(type)) return /^-?\d{1,38}(\.\d{1,38})?$/.test(v);
  if (type === "dateOnly") return validDay(v);
  if (dates.includes(type))
    return (
      validDay(v.slice(0, 10)) && /^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,3})?Z$/.test(v)
    );
  return true;
};
// Use the same bounded, exact partitions as internal/schema/decision.go.
// Each bit represents one row. Values on opposite sides of a boundary can
// select different rows even when no case uses equality at the boundary.
function decisionMasks(rows, column, type) {
  const numeric = quantities.includes(type);
  const date = dates.includes(type);
  const categories = new Map();
  const values = rows.map(({ all }) => {
    const { value } = all[column];
    if (date) return BigInt(Date.parse(value));
    if (type === "integer") return BigInt(value);
    if (numeric) {
      const [whole, fraction = ""] = value.split(".");
      return BigInt(whole + fraction.padEnd(38, "0"));
    }
    if (!categories.has(value)) categories.set(value, BigInt(categories.size));
    return categories.get(value);
  });
  const step = type === "dateOnly" ? 86400000n : 1n;
  const masks = new Set();
  for (const bound of values) {
    for (const x of numeric || date ? [bound - step, bound, bound + step] : [bound]) {
      let mask = 0n;
      values.forEach((value, i) => {
        const op = rows[i].all[column].op;
        if ((op === "eq" && x === value) || (op === "gt" && x > value) ||
            (op === "gte" && x >= value) || (op === "lt" && x < value) || (op === "lte" && x <= value))
          mask |= 1n << BigInt(i);
      });
      if (mask) masks.add(mask);
    }
  }
  return masks;
}

function validateDecisionRows(rows, columns, fact, match) {
  for (const row of rows) {
    assert(row.all?.length === columns.length && row.all.every((c, i) =>
      c.field === columns[i] && ["eq","lt","lte","gt","gte"].includes(c.op) &&
      !c.calc && !c.compareField && typeof c.value === "string"),
      "Use the same columns on each decision row. Compare each field with a fixed value.");
  }
  const [left, right = [(1n << BigInt(rows.length)) - 1n]] =
    columns.map((name, i) => decisionMasks(rows, i, fact(name).type));
  let reachable = 0n;
  for (const a of left) for (const b of right) {
    const hits = a & b;
    if (!hits) continue;
    const first = hits & -hits;
    if (match === "unique" && hits !== first) {
      const rest = hits ^ first;
      throw Error("Cases " + first.toString(2).length + " and " + (rest & -rest).toString(2).length +
        " overlap. This makes the result ambiguous. Change a boundary or use first match.");
    }
    reachable |= first;
  }
  rows.forEach((_, i) => assert(reachable & (1n << BigInt(i)),
    "Case " + (i + 1) + " is unreachable. Earlier cases cover every matching value."));
}

// A closed review loop can be intentional, but every declared path must
// still have an exit if the author has selected final statuses.
function validateCompletion(m, edges, commands, final) {
  const states = m.statuses.filter(s => s !== "archived");
  assert(Array.isArray(final) && final.length && new Set(final).size === final.length &&
    final.every(s => states.includes(s)), "Choose distinct final statuses.");
  const initial = m.behavior?.initialStatus || m.statuses[0];
  const generic = !m.behavior?.actions || m.behavior.actions.includes("changeStatus");
  const out = new Map(states.map(s => [s, []]));
  const incoming = new Map(states.map(s => [s, []]));
  const actions = Object.values(commands || {});
  for (const from of states) {
    for (const to of edges[from] || []) {
      if (from === to || !out.has(to)) continue;
      assert(!final.includes(from), "Final status " + from + " has an outgoing transition.");
      const owners = actions.filter(a => a.to?.includes(to));
      if (owners.length ? !owners.some(a => !a.from?.length || a.from.includes(from)) : !generic) continue;
      out.get(from).push(to);
      incoming.get(to).push(from);
    }
  }
  const walk = (map, start) => {
    const seen = new Set(start);
    for (const step of seen) for (const next of map.get(step) || []) seen.add(next);
    return seen;
  };
  const reachable = walk(out, [initial]), finishes = walk(incoming, final);
  for (const s of states) assert(reachable.has(s), "Unreachable status " + s + " from " + initial + ".");
  for (const s of states) assert(finishes.has(s), s + " has no path to a final status.");
}

export function validateWorkflowPolicy(m, policy, edges, actions, driver) {
  if (policy === undefined) return;
  const { version, migrateFrom, guards = [], rules = [], calendar } = policy || {};
  const int = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
  assert(
    only(policy, ["version", "migrateFrom", "rules", "guards", "calendar", "finalStatuses"]) &&
      int(version, 1, 2147483647) &&
      (migrateFrom === undefined || int(migrateFrom, 0, version - 1)) &&
      Array.isArray(rules) &&
      Array.isArray(guards) &&
      rules.length + guards.length > 0,
    "Add a rule or transition guard and set a positive policy version. Only earlier versions can migrate.",
  );
  if (policy.finalStatuses !== undefined) validateCompletion(m, edges, actions, policy.finalStatuses);
  if (calendar !== undefined) {
    const { weekdays, holidays = [] } = calendar || {};
    assert(
      only(calendar, ["weekdays", "holidays"]) &&
        known(weekdays, [1, 2, 3, 4, 5, 6, 7]) &&
        weekdays.length &&
        Array.isArray(holidays) &&
        holidays.length <= 366 &&
        holidays.every(validDay) &&
        new Set(holidays).size === holidays.length,
      "Choose working days and unique holiday dates.",
    );
  }
  const fields = new Map(workflowFields(m).map((f) => [f.name, f]));
  const operands = new Map(workflowRuleFields(m, driver).map(f => [f.name, f]));
  const fact = (name) => {
    const f = operands.get(name);
    if (!f && driver?.startsWith("node:") && m.fields.some((field) =>
        (field.options || field).authorizeLink && name === "@related." + field.name + ".status"))
      throw Error("For related status, choose an ordinary reference. Junction links are checked during the write.");
    assert(f, "Choose a public, stored field in this module. Protected facts cannot be used in a rule.");
    return f;
  };
  const names = new Set();
  let nodes = 0;
  const condition = (c, depth = 0) => {
    assert(
      object(c) && depth <= 8 && ++nodes <= 500,
      "Keep the policy within 500 conditions and eight levels.",
    );
    if ("not" in c) {
      assert(only(c, ["not"]), "NOT takes a single condition.");
      return condition(c.not, depth + 1);
    }
    if ("all" in c || "any" in c) {
      const key = "all" in c ? "all" : "any";
      assert(only(c, [key]) && Array.isArray(c[key]) && c[key].length, "Add a condition to every group.");
      return c[key].forEach((child) => condition(child, depth + 1));
    }
    assert(
      only(c, ["field", "op", "value", "compareField", "calc", "withField"]),
      "Use a supported comparison.",
    );
    const f = fact(c.field);
    let type = f.type;
    if (["present", "missing", "absent", "null"].includes(c.op)) {
      assert(only(c, ["field", "op"]), "Completeness checks take only a field.");
      return;
    }
    if (c.calc !== undefined) {
      if (["count", "sum"].includes(c.calc)) {
        assert(
          f.array && !("withField" in c) && (c.calc === "count" || quantities.includes(type)),
          "Count a list or sum a list of numeric values.",
        );
        if (c.calc === "count") type = "integer";
      } else {
        const arg = fact(c.withField);
        assert(
          ["add", "subtract", "multiply"].includes(c.calc) &&
            !f.array &&
            !arg.array &&
            quantities.includes(type) &&
            quantities.includes(arg.type),
          "Choose two numeric fields for this calculation.",
        );
        if (arg.type !== "integer") type = "decimal";
      }
    } else assert(!f.array && !("withField" in c), "Choose count or sum to compare a list.");
    if (["beforeNow", "afterNow"].includes(c.op)) {
      assert(dates.includes(type) && only(c, ["field", "op"]), "Choose a date for this comparison.");
      return;
    }
    assert(
      ["eq", "ne"].includes(c.op) ||
        ((quantities.includes(type) || dates.includes(type)) && ["lt", "lte", "gt", "gte"].includes(c.op)),
      "Choose a comparison supported by this type.",
    );
    if ("compareField" in c) {
      const arg = fact(c.compareField);
      assert(
        !("value" in c) &&
          !arg.array &&
          (arg.type === type || (quantities.includes(arg.type) && quantities.includes(type))),
        "Compare fields of compatible types.",
      );
    } else assert(literal(c.value, type), "Enter a valid " + type + " comparison value.");
  };
  for (const rule of rules) {
    assert(
      only(rule, ["id", "condition", "start", "end", "onWrite", "match", "outcomes"]) &&
        validId(rule.id) &&
        !names.has(rule.id) &&
        (rule.onWrite === undefined || rule.onWrite === true),
      "Give each rule a unique identifier.",
    );
    names.add(rule.id);
    assert(
      (rule.start === undefined || validDay(rule.start)) &&
        (rule.end === undefined || validDay(rule.end)) &&
        (!rule.start || !rule.end || rule.start <= rule.end),
      "Use valid effective dates in order.",
    );
    condition(rule.condition);
    if ("match" in rule || "outcomes" in rule) {
      const cases = rule.condition.any;
      const columns = cases?.[0].all?.map(c => c.field);
      assert(["first","unique"].includes(rule.match) && columns?.length && columns.length <= 2 &&
        new Set(columns).size === columns.length && cases.length <= 50 &&
        Array.isArray(rule.outcomes) && rule.outcomes.length === cases.length &&
        rule.outcomes.every(x => x === "allow" || x === "deny"), "Choose a result for each decision row.");
      validateDecisionRows(cases, columns, fact, rule.match);
    }
  }
  const protectedEdges = new Set();
  const eventNames = new Set();
  for (const g of guards) {
    assert(
      only(g, [
        "from",
        "to",
        "permission",
        "role",
        "rule",
        "unlessRule",
        "extraPermission",
        "required",
        "reason",
        "independent",
        "evidence",
        "signature",
        "reviewers",
        "parallel",
        "claimMinutes",
        "delegateMinutes",
        "decision",
        "guidance",
        "auditEvent",
        "afterMinutes",
        "withinMinutes",
        "escalation",
        "escalationMinutes",
      ]),
      "Use supported transition conditions.",
    );
    const key = g.from + "/" + g.to;
    assert(
      !protectedEdges.has(key) &&
        g.from !== g.to &&
        ![g.from, g.to].includes("archived") &&
        m.statuses.includes(g.from) &&
        m.statuses.includes(g.to) &&
        edges[g.from]?.includes(g.to),
      "Choose an allowed, non-archive transition with no other guard.",
    );
    protectedEdges.add(key);
    if (g.auditEvent !== undefined || g.decision === "record") {
      assert(g.decision && typeof g.auditEvent === "string" &&
        /^[a-z][a-z0-9_]{0,30}\.[a-z][a-z0-9_]{0,30}$/.test(g.auditEvent) &&
        !/^(auth|audit|iam|admin|system|workflow|tenant|service|session|console)\./.test(g.auditEvent) &&
        !eventNames.has(g.auditEvent),
        "Use a distinct business audit event such as claims.submitted on a named decision.");
      eventNames.add(g.auditEvent);
    }
    assert(
      (g.rule === undefined || names.has(g.rule)) &&
        (g.permission === undefined || policyPermission(g.permission)) &&
        (g.role === undefined || validId(g.role)) &&
        ["reason", "independent", "parallel"].every((k) => g[k] === undefined || g[k] === true) &&
        Object.keys(g).length > 2,
      "Select a rule, role, scoped permission or transition requirement.",
    );
    if (g.unlessRule !== undefined || g.extraPermission !== undefined) {
      assert(policy.rules?.some(r=>r.id===g.unlessRule && !r.onWrite) && g.unlessRule!==g.rule &&
        decisionGrant(g.extraPermission) && ![g.permission,g.escalation].includes(g.extraPermission) &&
        (!g.reviewers || Array.isArray(g.reviewers) && !g.reviewers.some(r=>r?.permission===g.extraPermission)),
        "Choose a separate conditional permission and a transition rule.");
    }
    if (g.required !== undefined) {
      assert(known(g.required, [...fields.keys()]) && g.required.length, "Select public required fields.");
    }
    for (const key of ["evidence", "signature"])
      if (key in g) {
        const f = fields.get(g[key]);
        assert(f && ["string", "uuid"].includes(f.type) && !f.array, "Select a text or UUID reference.");
      }
    if (g.signature) assert(g.signature !== g.evidence, "Keep evidence and approval references separate.");
    if (g.guidance !== undefined)
      assert(g.decision && typeof g.guidance === "string" && g.guidance === g.guidance.trim() &&
        [...g.guidance].length <= 180 && !/[\u0000-\u001f\u007f]/.test(g.guidance),
      "Use one line of public decision guidance, up to 180 characters.");
    if (g.decision !== undefined) {
      assert(decisionKinds.includes(g.decision) && m.behavior?.transitions?.[g.from]?.includes(g.to) &&
        decisionGrant(g.permission) && (!g.escalation || decisionGrant(g.escalation)) && !reservedClaimRole.test(g.role) &&
        g.reason && !!g.independent !== creatorDecision(g.decision) && !g.reviewers && !g.parallel &&
        !g.claimMinutes && (!m.behavior.actions || ["find", "changeStatus"].every(a => m.behavior.actions.includes(a))) &&
        !Object.values(actions || {}).some(a => [a.to].flat().includes(g.to)),
      "A decision needs an explicit transition, read and status access, a business permission and a reference. " +
        "Withdrawal and resubmission are creator-only. Other decisions require an independent reviewer. Keep votes and custom actions separate.");
    }
    if (g.escalationMinutes !== undefined)
      assert(int(g.escalationMinutes, 1, 10080) && int(g.withinMinutes, 1, 527040 - g.escalationMinutes) &&
        decisionGrant(g.escalation),
      "An extension needs a deadline and a business permission such as claims:late. Use 1 to 10,080 extra minutes and at most 527,040 in total.");
    assert(
      ["afterMinutes", "withinMinutes"].every((k) => g[k] === undefined || int(g[k], 1, 527040)) &&
        (!g.afterMinutes || !g.withinMinutes || g.afterMinutes < g.withinMinutes) &&
        (g.escalation === undefined || (g.withinMinutes && policyPermission(g.escalation))),
      "Set a positive time limit after the delay. Escalations require a deadline and a scoped permission.",
    );
    if (g.reviewers !== undefined || g.parallel) {
      assert(
        Array.isArray(g.reviewers) &&
          g.reviewers.length &&
          (!m.behavior?.actions || m.behavior.actions.includes("changeStatus")) &&
          g.reviewers.every(
            (v) => only(v, ["permission", "count"]) && policyPermission(v.permission) && int(v.count, 1, 100),
          ) &&
          new Set(g.reviewers.map((v) => v.permission)).size === g.reviewers.length &&
          g.reviewers.reduce((n, v) => n + v.count, 0) <= 100 &&
          !Object.values(actions || {}).some((a) => [a.to].flat().includes(g.to)),
        "Use unique reviewer grants, up to 100 votes, and a destination handled by the status endpoint.",
      );
    }
    if (g.delegateMinutes !== undefined)
      assert(int(g.claimMinutes, 1, 1440) && int(g.delegateMinutes, 1, g.claimMinutes),
        "Set the delegation window between one minute and the assigned review window.");
    if (g.claimMinutes !== undefined) {
      assert(!reservedClaimRole.test(g.role),
        "Choose a reviewer role such as finance. IAM operations cannot be review roles.");
      assert(
        int(g.claimMinutes, 1, 1440) && !g.parallel && g.reviewers?.length &&
          (!m.behavior?.actions || m.behavior.actions.includes("find")) &&
          [g.permission, g.escalation, ...g.reviewers.map(v => v.permission)]
            .every(grant => !grant || !reservedClaimPermission.test(grant)),
        "Reviewer claims need 1–1440 minutes, sequential groups, record reads and business grants. Keep workflow:assign for coordinators.",
      );
    }
  }
  const recovery = guards.filter(g => recoveryKinds.includes(g.decision));
  if (recovery.length) validateRecovery(m, recovery, edges);
}

// A recovery path can restore exactly the previous local status. Keep
// number reservations and document release on their own reviewed paths.
function validateRecovery(m, guards, edges) {
  const [perform, report, undo] = recoveryKinds.map(name => guards.find(g => g.decision === name));
  assert(guards.length === 3 && perform && report && undo &&
    perform.to === report.from && report.to === undo.from && undo.to === perform.from &&
    new Set(guards.map(g => g.permission)).size === 3,
    "Use one complete compensation path with three distinct business permissions.");
  const initial = m.behavior?.initialStatus || m.statuses[0];
  assert(![perform.to, report.to].includes(initial) && edges[report.to]?.length === 1 &&
    !edges[perform.to]?.includes(perform.from),
    "Only compensation may return failed work to its starting status. Remove any direct return first.");
  for (const edge of [perform, report])
    for (const [from, targets] of Object.entries(edges))
      assert(from === edge.from || !targets.includes(edge.to),
        "Remove the extra path from " + from + " to " + edge.to + " before using compensation.");
  assert(!m.behavior?.release && !m.fields.some(f => f.numbering?.reserveUntil || f.numbering?.voidOn),
    "Keep document release and number reservations separate from a compensation workflow.");
}

export const portalCommand = (action) =>
  action?.method === "PATCH" && !action.async && !action.builtin && (!action.target || action.target === "record") &&
  action.from?.length > 0 && action.to?.length === 1 && !Object.keys(action.input || {}).length &&
  /^[a-zA-Z0-9_-]+$/.test(action.path);
export const portalColumn = (f) =>
  !f.array && !f.options?.internal && !f.options?.inputOnly &&
  ["string","text","integer","number","boolean","email","phone","dateOnly","decimal","percentage","uuid","ref","enum"].includes(f.type);

function scenarioValue(f, value) {
  if (value === null) return true; // Exercise explicit null separately from an absent key.
  const options = f.options || f;
  if (f.array) {
    const item = { ...f, array: false };
    return Array.isArray(value) && value.length <= 32 && (!f.required || value.length > 0) &&
      (options.minItems == null || value.length >= options.minItems) &&
      (options.maxItems == null || value.length <= options.maxItems) &&
      (!options.uniqueItems || new Set(value).size === value.length) &&
      value.every((entry) => entry !== null && scenarioValue(item, entry));
  }
  if (f.type === "boolean") return typeof value === "boolean";
  if (f.type === "integer" || f.type === "number")
    return (f.type === "integer" ? Number.isSafeInteger(value) : Number.isFinite(value)) &&
      (options.min == null || value >= options.min) && (options.max == null || value <= options.max);
  if (typeof value !== "string" || [...value].length > 256 || (f.required && !value)) return false;
  if (f.type === "string" || f.type === "text")
    return (options.minLength == null || [...value.trim()].length >= options.minLength) &&
      (options.maxLength == null || [...value].length <= options.maxLength);
  if (f.type === "enum") return (f.values || f.arg?.split(",").map((v) => v.trim()) || []).includes(value);
  if (f.type === "date") return validDay(value) || literal(value, "timestamp");
  if (f.type === "decimal" || f.type === "percentage") {
    const [precision, scale] = f.arg?.split(",").map(Number) || [f.precision, f.scale ?? 0];
    if (!Number.isInteger(precision) || !Number.isInteger(scale) ||
        precision < 1 || precision > 38 || scale < 0 || scale >= precision) return false;
    return fieldValues.valid({ type: f.type, precision, scale,
      minExact: options.minExact, maxExact: options.maxExact }, value);
  }
  return fieldValues.valid(f, value);
}

// A scenario can check the decision alone, or the specific reason as well.
// Always use the declared case order. No fixture or condition values in labels.
export function scenarioPaths(rule) {
  const paths = {};
  if (rule.match) {
    rule.outcomes.forEach((outcome, i) => {
      paths["case:" + (i + 1)] = "Case " + (i + 1) + (outcome === "allow" ? " · Allow" : " · Deny");
    });
    paths.unmatched = "No matching case";
  } else {
    paths["condition:true"] = "Condition met";
    paths["condition:false"] = "Condition not met";
  }
  paths.unknown = "Missing or invalid input";
  paths.inactive = "Outside effective dates";
  return paths;
}

export function scenarioCommands(m) {
  const b = m.behavior || {};
  if (b.actions && !b.actions.includes("create")) return [];
  return Object.entries(b.customActions || {}).filter(([, a]) =>
    a.method === "PATCH" && !a.async && !a.builtin && (!a.target || a.target === "record") && !Object.keys(a.input || {}).length &&
    a.to?.length === 1 && a.to[0] !== b.release?.granted,
  ).map(([name]) => name);
}
export const scenarioActors = ["creator", "reviewer", "anonymous", "unassigned"];
export const scenarioCodes = [200, 400, 401, 403, 404, 409, 412, 422, 428];

// Publications are source metadata. The compiler emits only a consumer's
// reviewed local rule. Never follow a publisher during an application write.
export function libraryFields(m) {
  return workflowFields(m).filter(
    (f) => !f.computed && !m.behavior?.computed?.[f.name] && (!f.options || allowed(f.options)),
  );
}

export function publicationInputs(m, rule, driver) {
  assert(
    !m.iam && m.domain !== "iam" && !rule?.onWrite,
    "Only business rule definitions can be published. Keep write checks in their local policy.",
  );
  validateWorkflowPolicy(m, { version: 1, rules: [rule] }, transitionsFor(m), m.behavior?.customActions, driver);
  const names = new Set();
  function walk(node) {
    if (node.not) return walk(node.not);
    if (node.any || node.all) return (node.any || node.all).forEach(walk);
    for (const key of ["field", "compareField", "withField"]) if (node[key]) names.add(node[key]);
  }
  walk(rule.condition);
  assert(names.size > 0 && names.size <= 32, "A published rule can use up to 32 public fields.");
  const fields = new Map(libraryFields(m).map((f) => [f.name, f]));
  return [...names].map((name) => {
    const field = fields.get(name);
    assert(
      field,
      "Publish only rules using public, stored fields. Keep actor, related and calculated facts local.",
    );
    const { type } = field;
    const input = { name, type };
    if (field.array) input.array = true;
    if (type === "enum") input.values = field.values || field.arg?.split(",").map((s) => s.trim());
    if (["decimal", "percentage"].includes(type)) {
      const [precision, scale] = field.arg?.split(",").map(Number) || [field.precision, field.scale];
      input.precision = precision;
      if (scale) input.scale = scale;
    }
    return input;
  });
}

export function validateRuleLibrary(m, library, driver) {
  if (library === undefined) return;
  const series = (id) => typeof id === "string" && /^[0-9a-f]{32}$/.test(id);
  const size = (list) => list === undefined || (Array.isArray(list) && list.length > 0 && list.length <= 32);
  assert(
    !m.iam &&
      m.domain !== "iam" &&
      only(library, ["releases", "pins"]) &&
      (library.releases || library.pins) &&
      size(library.releases) &&
      size(library.pins),
    "A business rule library supports up to 32 published versions and 32 pinned rules.",
  );
  const versions = new Map(),
    ids = new Map();
  for (const item of library.releases || []) {
    assert(
      only(item, ["series", "version", "rule", "inputs"]) &&
        series(item.series) &&
        item.version === (versions.get(item.series) || 0) + 1 &&
        object(item.rule) &&
        (!ids.has(item.rule.id) || ids.get(item.rule.id) === item.series) &&
        (!versions.has(item.series) || ids.get(item.rule.id) === item.series) &&
        !Object.hasOwn(item.rule, "onWrite"),
      "Keep each published rule's version history in sequence and its write policy local.",
    );
    const inputs = publicationInputs(m, item.rule, driver);
    assert(
      Array.isArray(item.inputs) &&
        inputs.length === item.inputs.length &&
        inputs.every(
          (input, i) =>
            only(item.inputs[i], Object.keys(input)) &&
            Object.keys(input).every((key) => JSON.stringify(input[key]) === JSON.stringify(item.inputs[i][key])),
        ),
      "A rule library input changed. Keep its original public field and type.",
    );
    versions.set(item.series, item.version);
    ids.set(item.rule.id, item.series);
  }
  const fields = new Set(libraryFields(m).map((f) => f.name)),
    local = new Set();
  const rules = m.behavior?.workflowPolicy?.rules || [];
  for (const pin of library.pins || []) {
    assert(
      only(pin, ["id", "series", "version", "fields"]) &&
        validId(pin.id) &&
        !ids.has(pin.id) &&
        !local.has(pin.id) &&
        rules.some((r) => r.id === pin.id) &&
        series(pin.series) &&
        !versions.has(pin.series) &&
        Number.isSafeInteger(pin.version) &&
        pin.version >= 1 &&
        pin.version <= 32 &&
        size(pin.fields) &&
        pin.fields?.length &&
        new Set(pin.fields).size === pin.fields.length &&
        pin.fields.every((name) => fields.has(name)),
      "Keep each pinned rule and its distinct public field mappings, or detach it first.",
    );
    local.add(pin.id);
  }
}

export function validateScenarios(m, scenarios, policy, driver) {
  if (scenarios === undefined) return;
  assert(m.domain !== "iam" && policy && Array.isArray(scenarios) && scenarios.length <= 32,
    "Choose a business rule and up to 32 scenarios.");
  const fields = new Map(workflowFields(m).map((f) => [f.name, f]));
  const ids = new Set();
  for (const entry of scenarios) {
    assert(only(entry, ["id", "rule", "at", "facts", "expected", "expectedPath", "requests"]) &&
      validId(entry.id) && !ids.has(entry.id), "Give each scenario a unique ID starting with a letter.");
    ids.add(entry.id);
    const rule = policy.rules?.find((rule) => rule.id === entry.rule);
    assert(rule && ["allow", "deny"].includes(entry.expected),
      "Choose an existing rule and an expected result for scenario " + entry.id + ".");
    if (Object.hasOwn(entry, "expectedPath"))
      assert(typeof entry.expectedPath === "string" && Object.hasOwn(scenarioPaths(rule), entry.expectedPath),
        "Update the expected reason in scenario " + entry.id + " to match its rule.");
    assert(literal(entry.at, "timestamp"), "Choose a valid UTC time for scenario " + entry.id + ".");
    assert(object(entry.facts) && Object.keys(entry.facts).length <= 32,
      "Use up to 32 fictional public fields in scenario " + entry.id + ".");
    if (Object.hasOwn(entry, "requests")) {
      const commands = scenarioCommands(m);
      assert(!driver || ["go:sqlite","go:postgres","node:sqlite","node:postgres"].includes(driver),
        "HTTP checks require a SQLite or PostgreSQL project. Requests always use temporary SQLite.");
      if (driver?.startsWith("node:"))
        assert(!m.iam && m.domain !== "iam" && !m.name?.includes("/") && !m.fields.some(f => f.parent),
          "Choose a top-level business module for a Node.js HTTP scenario.");
      assert(Array.isArray(entry.requests) && entry.requests.length > 0 && entry.requests.length <= 16,
        "Add 1 to 16 command requests for " + entry.id + ".");
      assert(!Object.keys(entry.facts).some(key => Object.hasOwn(m.behavior?.computed || {}, key)),
        "Remove calculated fields from the HTTP create request.");
      entry.requests.forEach((r, i) => assert(only(r, ["actor","command","code","status"]) &&
        commands.includes(r.command) && scenarioActors.includes(r.actor) && scenarioCodes.includes(r.code) &&
        m.statuses?.includes(r.status), "Check the command, actor, HTTP result and stored status for request " + (i + 1) + " in " + entry.id + "."));
    }
    for (const [name, value] of Object.entries(entry.facts)) {
      const field = fields.get(name);
      assert(field, "Use only public fields in scenario " + entry.id + ".");
      assert(scenarioValue(field, value), "Check " + name + " in scenario " + entry.id +
        (field.array ? ". Use up to 32 " + field.type + " values within the field limits." :
          ". Use a " + field.type + " value within the field limits."));
    }
  }
}

export function supportsTrash(m) {
  const b = m.behavior || {};
  const actions = b.actions || defaultOperations(m);
  // Node writes an explicit all-to-all table for an unconstrained status field.
  const statuses = m.statuses || [];
  const simple = !Object.keys(b.transitions || {}).length ||
    statuses.every(from => Array.isArray(b.transitions[from]) &&
      statuses.every(to => from === to || b.transitions[from].includes(to)));
  return !m.iam && m.domain !== "iam" && !m.name?.includes("/") &&
    !statuses.includes("archived") && simple &&
    !b.managedStatuses?.length && !m.files && !b.files && !b.publication && !m.accessRules?.length && !m.lockedViews?.length &&
    !b.workflowPolicy && !b.schedule && !b.release && !b.recordScope && !b.contextPolicy &&
    !b.portal && !b.existingTable && !b.storage && !Object.keys(b.customActions || {}).length &&
    !m.fields?.some(f => f.numbering || f.parent || ["sequence", "image", "file", "document"].includes(f.type)) &&
    Array.isArray(actions) && ["list", "find", "archive", "restore"].every(op => actions.includes(op));
}

export function validateSoftDelete(m) {
  if (m.behavior?.softDelete === undefined) return;
  assert(m.behavior.softDelete === true && supportsTrash(m),
    "Trash requires a top-level business module with list, find, archive and restore enabled. Use a module without the archived status, restricted transitions, policies, managed files, numbering, custom actions or custom storage.");
}

export function supportsRegister(m) {
  const b=m.behavior || {};
  return !b.workflowPolicy && !b.auditTrail && !b.release && !m.files && !b.files &&
    !m.fields?.some(f => ["file", "image", "document"].includes(f.type)) && m.domain !== "iam" &&
    !m.name.includes("/") && Array.isArray(b.actions) && b.actions.includes("create") && b.actions.includes("find") &&
    b.actions.every(key=>["list","find","create"].includes(key)) &&
    Object.values(b.customActions||{}).every(a=>a.method==="PATCH" && (!a.target||a.target==="record") && !a.async && !a.builtin);
}

// Node journals generated business records by default. The Go workflow
// declares its audit trail explicitly. Check the driver on the final plan.
export function validateRecordScope(m, driver) {
  const b = m.behavior || {};
  if (b.recordScope === undefined) return;
  const node = driver?.startsWith("node:");
  const business = m.domain !== "iam" && !m.name.includes("/") && !m.iam;
  if (node) {
    assert(business && !/^(iam|users?|sessions?|roles?|permissions?|auth)$/i.test(m.name) &&
      !b.release && !b.auditTrail && !m.fields?.some(f => f.parent),
      "Record access requires a top-level Node.js business module with its generated journal.");
    assert(!m.fields?.some(f => ["assignedTo", "assignment", "assigneeId", "ownerId"].includes(f.name)),
      "Rename ownership or assignment fields before applying record access. The issuer supplies assignments.");
    assert(!m.fields?.some(f => f.hierarchyDepth || f.options?.hierarchyDepth || f.mode === "sync"),
      "Record access cannot hide part of a hierarchy or a synchronized copy. Keep these in a separate module.");
  }
  if (b.recordScope === "register") {
    assert((!driver || driver.startsWith("go:")) && supportsRegister(m),
      "A shared register needs Go, create and find. Remove managed files and keep only list and immediate record commands alongside them.");
  } else if (b.recordScope === "assigned") {
    assert((!driver || node || driver.startsWith("go:") && b.auditTrail) && b.workflowPolicy && business &&
      Object.values(b.customActions || {}).every(a => !a.target || a.target === "record"),
      "Assigned access requires an audited top-level business workflow with record commands.");
  } else {
    assert(b.recordScope === "creator" && business && !b.auditTrail && !b.workflowPolicy && !b.release &&
      !Object.keys(b.customActions || {}).length,
      "Creator access requires a top-level business module without shared workflows, history or custom actions.");
  }
}

export function validateScopedLink(target, link) {
  const options = link.options || link;
  assert(options.check !== false && options.onDelete !== "allow" && !options.copy &&
    (!target.actions || target.actions.includes("find")),
    "A scoped reference requires Find, checked IDs, restricted deletion and no copied fields.");
}

export function validDeadlineInstant(value) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(value) &&
    validDay(value.slice(0,10)) && Number.isFinite(Date.parse(value));
}

// Timers are restricted to one ordinary terminal expiry. Interactive guards,
// authored decisions and protected fields require their own human workflow.
export function expiryCandidate(m, b = m?.behavior) {
  const from = m?.statuses?.[0];
  const p = b?.workflowPolicy;
  const g = p?.guards?.[0];
  if (!m || !b || !/^[a-z][A-Za-z0-9]*$/.test(m.name) || m.iam || m.parent ||
    m.domain || b.domain || b.iam || b.singular && b.singular !== m.name ||
    !["open","active","available","draft","issued","live","pending"].includes(from) ||
    m.statuses.length !== 2 || m.statuses[1] !== "expired" || b.initialStatus && b.initialStatus !== from ||
    b.transitions?.[from]?.length !== 1 || b.transitions[from][0] !== "expired" ||
    b.transitions.expired?.length !== 0 || Object.keys(b.transitions).length !== 2 ||
    b.actions && (!b.actions.includes("find") || !b.actions.includes("changeStatus")) ||
    b.contextPolicy || b.recordScope || b.release || b.portal || b.existingTable || b.softDelete || b.files ||
    b.privacySubject || b.businessContext || b.schedule?.notification ||
    ["rules","accessRules","computed","managedStatuses","customActions","permissions","relations"]
      .some(k => Object.keys(b[k] || {}).length) ||
    !m.fields.every(f => allowed(f) && allowed(f.options || {}) && !f.sensitive && !f.options?.sensitive &&
      !f.ref && !f.computed && !f.numbering && !f.requiredWhen && !f.options?.requiredWhen &&
      !f.mutableWhen && !f.options?.mutableWhen &&
      ["string","text","integer","number","boolean","date","dateOnly","timestamp","decimal"].includes(f.type)) ||
    !p || p.migrateFrom !== undefined || p.rules?.length || p.guards?.length !== 1 ||
    p.finalStatuses?.length && (p.finalStatuses.length !== 1 || p.finalStatuses[0] !== "expired") ||
    !only(g, ["from","to","permission","afterMinutes","withinMinutes"]) ||
    g.from !== from || g.to !== "expired" || g.permission !== m.name + ":expire" ||
    !(g.afterMinutes > 0 && g.withinMinutes > g.afterMinutes && g.withinMinutes <= 527040)) return;
  return g;
}

export function validateDeadlineSchedule(b, driver, m) {
  if (b.schedule !== undefined) {
    const s = b.schedule;
    assert((!driver || ["go:postgres","go:sqlite","node:postgres","node:sqlite"].includes(driver)) &&
      only(s, ["version","first","minutes","attempts","zone","backoff","skipAfter","notification","expireFrom"]) && validDeadlineInstant(s.first) &&
      Number.isInteger(s.version) && s.version > 0 && s.version <= 2147483647 &&
      Number.isInteger(s.attempts) && s.attempts >= 1 && s.attempts <= 16 &&
      Number.isInteger(s.minutes) && s.minutes >= 0 && s.minutes <= 525600 &&
      b.workflowPolicy?.guards?.some(g => g.withinMinutes),
      "Choose SQLite or PostgreSQL with a deadline, a UTC start, an interval of 0–525600 minutes and 1–16 attempts.");
    if (Object.hasOwn(s, "expireFrom"))
      assert(typeof s.expireFrom === "string" && expiryCandidate(m, b)?.from === s.expireFrom,
        "Scheduled expiry needs a single transition to expired, a wait, a later deadline and the module’s expiry permission. Remove interactive rules, protected fields and notices.");
    if (s.notification !== undefined) {
      const n = s.notification;
      const team = v => typeof v === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(v);
      assert(only(n, ["team", "template", "escalation", "after", "from", "to"]) &&
        team(n.team) && ["overdue", "follow-up"].includes(n.template),
        "Choose a template and team. Use up to 40 lowercase letters, numbers or hyphens starting with a letter.");
      assert(!Object.hasOwn(n, "from") && !Object.hasOwn(n, "to") ||
        b.workflowPolicy.guards.some(g => g.withinMinutes > 0 && g.from === n.from && g.to === n.to),
      "Select a transition with a deadline for team notices.");
      assert(n.escalation === undefined && n.after === undefined ||
        team(n.escalation) && n.escalation !== n.team && Number.isInteger(n.after) && n.after >= 1 && n.after <= 10080,
        "Choose a different team and a delay of 1 to 10,080 minutes for escalation.");
    }
    if (s.backoff !== undefined) assert(Number.isInteger(s.backoff) && s.backoff >= 1 && s.backoff <= 3600,
      "Choose a retry delay from 1 to 3600 seconds.");
    if (s.skipAfter !== undefined) assert(Number.isInteger(s.skipAfter) && s.skipAfter >= 1 && s.skipAfter <= 10080 &&
      (s.zone || s.minutes), "Use a recurring schedule to skip late checks after 1 to 10080 minutes.");
    if (s.zone !== undefined) {
      assert(typeof s.zone === "string" && s.zone.length <= 64 && /^(UTC|[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/.test(s.zone) &&
        s.minutes===0 && Date.parse(s.first)%60000===0, "Use a named time zone and a first check on a whole minute without a repeat interval.");
      let date;
      try {
        date = new Intl.DateTimeFormat("sv-SE", {timeZone:s.zone, year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(s.first));
      } catch { throw Error("Enter an IANA time zone such as Africa/Dar_es_Salaam."); }
      const cal = b.workflowPolicy.calendar;
      if (cal) assert(cal.weekdays?.includes(new Date(date+"T00:00:00Z").getUTCDay()||7) && !cal.holidays?.includes(date),
        "Choose a first check on a working day in the schedule time zone.");
    }
  }
}

export function contextActions(m) {
  const b = m.behavior || {};
  const ops = new Set(b.actions || defaultOperations(m));
  if (ops.delete("list")) ops.add("find");
  for (const key of Object.keys(b.customActions || {})) ops.add(key);
  for (const {name} of documentOperations(m)) if (name !== "unarchive") ops.add(name);
  if (b.auditTrail) for (const key of ["auditHistory", "auditExport"]) ops.add(key);
  if (b.release) for (const key of ["uploadFile", "downloadFile", "listFiles", "deleteFile"]) ops.add(key);
  return [...ops];
}
export function fieldAccessCandidates(m) {
  return m.fields.filter(
    (f) =>
      allowed(f) &&
      !f.required &&
      !f.array &&
      !f.immutable &&
      ["string", "email", "phone"].includes(f.type) &&
      !queryCredential.test(f.name) &&
      !m.lockedIndexes?.includes(f.name) &&
      !m.lockedAssignments?.includes(f.name) &&
      !m.behavior?.contextPolicy?.fields?.[f.name] &&
      !m.behavior?.computed?.[f.name] &&
      !f.options?.unique &&
      f.options?.default === undefined &&
      !f.options?.dynamicDefault &&
      !m.behavior?.portal?.columns?.includes(f.name) &&
      !Object.values(m.behavior?.customActions || {}).some((a) => a.set?.[f.name] !== undefined) &&
      !m.behavior?.indexes?.some((i) => Object.hasOwn(i.fields, f.name)),
  );
}
export function validateContextPolicy(m, driver) {
  const policy = m.behavior?.contextPolicy;
  if (policy === undefined) return;
  assert(
    (!driver || /^(go|node):/.test(driver)) && m.domain !== "iam" && !m.iam,
    "Use a business module for context policies.",
  );
  if (driver?.startsWith("node:")) {
    const b=m.behavior;
    assert(!m.name.includes("/") && !/^(iam|users?|sessions?|roles?|permissions?|auth)$/i.test(m.name) &&
      !b.release && !b.auditTrail && !m.fields.some(f => f.parent || f.hierarchyDepth || f.options?.hierarchyDepth ||
        f.mode === "sync" || ["assignedTo", "assignment", "assigneeId", "ownerId"].includes(f.name)),
      "Use a top-level Node.js business module without mirrored fields or ownership inputs. The issuer provides assignments.");
    assert(Object.values(b.customActions || {}).every(a => (!a.target || a.target==="record") && !a.projection),
      "Use record actions with a contextual policy. Collection queries need separate access rules.");
  }
  const code = (s) => typeof s === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(s);
  const valid = (v) => v === undefined || code(v);
  assert(
    only(policy, ["version", "tenant", "organization", "rules", "fields"]) &&
      Number.isInteger(policy.version) &&
      policy.version >= 1 &&
      policy.version <= 2147483647 &&
      valid(policy.tenant) &&
      valid(policy.organization) &&
      Array.isArray(policy.rules) &&
      policy.rules.length >= 1 &&
      policy.rules.length <= 64,
    "Use a positive policy version, exact scope codes and 1 to 64 rules.",
  );
  if (policy.fields !== undefined) {
    const grant = (value) =>
      typeof value === "string" &&
      value.length <= 128 &&
      /^[A-Za-z][A-Za-z0-9_.-]*(:[A-Za-z0-9_.-]+)+$/.test(value);
    assert(object(policy.fields) && Object.keys(policy.fields).length, "Select a field for protection.");
    for (const [key, field] of Object.entries(policy.fields)) {
      const target = m.fields.find((f) => f.name === key);
      assert(
        target &&
          !target.required &&
          !target.array &&
          !target.immutable && !target.internal && !target.inputOnly && !target.computed &&
          !target.options?.unique && !target.unique && !target.index &&
          !target.visibleWhen && !target.options?.visibleWhen &&
          !m.behavior?.computed?.[key] && !m.behavior?.indexes?.some(i=>Object.hasOwn(i.fields,key)) &&
          !Object.values(m.behavior?.customActions || {}).some(a=>Object.hasOwn(a.set || {}, key)) &&
          ["string", "email", "phone"].includes(target.type) &&
          only(field, ["read", "write", "mask"]) &&
          grant(field.read) &&
          grant(field.write) &&
          [undefined, "redact", "last4"].includes(field.mask),
        "Use a supported field and exact read and write permission codes.",
      );
    }
  }
  const names = new Set();
  for (const r of policy.rules) {
    assert(
      only(r, ["name", "actions", "effect", "subject", "role", "purpose", "from", "until"]) &&
        code(r.name) &&
        !names.has(r.name) &&
        ["allow", "deny"].includes(r.effect) &&
        ["any", "creator", "assigned", "independent"].includes(r.subject) &&
        valid(r.role) &&
        valid(r.purpose),
      "Use a unique rule name and exact role and purpose codes. Start each code with a letter.",
    );
    names.add(r.name);
    assert(
      known(r.actions, contextActions(m)) &&
        r.actions.length &&
        !(r.actions.includes("create") && ["assigned", "independent"].includes(r.subject)),
      "Select enabled operations. Creation cannot require an existing assignment or an independent review.",
    );
    assert(
      [r.from, r.until].every((value) => value === undefined || validDeadlineInstant(value)) &&
        (!r.from || !r.until || Date.parse(r.from) < Date.parse(r.until)),
      "Enter UTC dates in order. The end must be after the start.",
    );
  }
}

export function validateReplay(m, driver) {
  const b = m.behavior;
  if (b?.idempotencySeconds === undefined) return;
  assert(Number.isSafeInteger(b.idempotencySeconds) && b.idempotencySeconds >= 1 &&
    b.idempotencySeconds <= 2592000 && !m.iam && m.domain !== "iam" &&
    (!driver || /^(go|node):(postgres|sqlite|mysql|mongodb)$/.test(driver)),
    "Use 1 to 2,592,000 seconds for business modules with PostgreSQL, SQLite, MySQL or MongoDB.");
  assert(!b.actions || b.actions.includes("find") && (b.actions.includes("create") || b.actions.includes("update")),
    "Keep Find and at least one of Create or Update enabled for request replay.");
}

export function validateBehavior(m, driver) {
  const b = m.behavior;
  // A link created by the schema editor owns both references and the unique
  // key. Reject partial changes from the index editor or an imported draft.
  const links = m.fields?.filter((f) => f.options?.authorizeLink) || [];
  if (links.length) {
    const [left, right] = links;
    assert(links.length === 2 && left.arg !== right.arg && !links.some((f) => f.arg === m.name),
      "A link module needs references to two different modules.");
    const pairs = Array.isArray(b?.indexes) && b.indexes.filter((index) =>
      object(index?.fields) && Object.keys(index.fields).length === 2 &&
      index.fields[left.name] === 1 && index.fields[right.name] === 1);
    assert(pairs?.length === 1 && pairs[0].options?.unique === true,
      "Keep one unique index on the two link fields.");
  }
  if (!b) return;
  const keys = [
    "softDelete",
    "files",
    "publication",
    "unarchive",
    "exportFields",
    "recordScope",
    "contextPolicy",
    "release",
    "scenarios",
    "ruleLibrary",
    "schedule",
    "portal",
    "storage",
    "relations",
    "existingTable",
    "auditTrail",
    "idempotencySeconds",
    "workflowPolicy",
    "initialStatus",
    "transitions",
    "actions",
    "bulk",
    "basePath",
    "indexes",
    "computed",
    "permissions",
    "customActions",
  ];
  assert(
    only(b, keys) && new TextEncoder().encode(JSON.stringify(b)).length <= 32768,
    "Check the module settings and keep them under 32 KB.",
  );
  const fields = new Map(m.fields.map((f) => [f.name, f])),
    states = m.statuses;
  validateSoftDelete(m);
  validateRecordScope(m, driver);
  validateContextPolicy(m, driver);
  if (b.release !== undefined) {
    const p=b.release;
    const slots=m.fields.filter(f=>["file","image","document"].includes(f.type));
    const transitions=transitionsFor(m);
    const protectedStage=to=>{
      const incoming=Object.keys(transitions).filter(s=>transitions[s].includes(to));
      return incoming.length && incoming.every(from=>(to!==p.granted||from===p.approval) &&
        b.workflowPolicy?.guards?.some(g=>g.from===from&&g.to===to&&g.independent));
    };
    assert((!driver||driver.startsWith("go:")) && b.auditTrail &&
      only(p,["version","field","approval","granted","minutes","delegation","document"]) && p.version===1 &&
      Number.isInteger(p.minutes)&&p.minutes>0&&p.minutes<=1440 &&
      slots.length===1&&slots[0].type==="document"&&slots[0].name===p.field&&!slots[0].array &&
      p.approval!==p.granted&&[p.approval,p.granted].every(s=>states.includes(s)&&s!==(b.initialStatus||states[0])&&protectedStage(s)) &&
      transitions[p.granted]?.length,
      "Use one document field, record history, independent approval and issue guards, an exit from the granted status and 1–1440 minutes.");
  }
  if (b.release?.document !== undefined) {
    const d = b.release.document;
    assert(only(d, ["formats", "maxKiB", "scan", "signature", "classification"]) &&
      (d.classification === undefined || d.scan && (d.classification === "confidential" ||
        d.classification === "restricted" && d.signature)) &&
      Array.isArray(d.formats) && d.formats.length && new Set(d.formats).size === d.formats.length &&
      d.formats.every(f => ["txt","csv","pdf","png","jpeg"].includes(f)) &&
      Number.isInteger(d.maxKiB) && d.maxKiB >= 1 && d.maxKiB <= 8192 &&
      typeof d.scan === "boolean" && typeof d.signature === "boolean",
      "Choose document formats, a size from 1 to 8192 KiB and explicit verification requirements.");
  }
  if (b.release?.delegation!==undefined){
    const d=b.release.delegation;
    const issue=Object.values(b.customActions||{}).filter(a=>a.to?.includes(b.release.granted));
    assert(only(d,["version","provider","module","collection","purpose","timeoutMs"])&&d.version===1&&
      [d.provider,d.module,d.collection,d.purpose].every(v=>typeof v==="string")&&
      /^[a-z][a-z0-9-]{0,62}$/.test(d.provider)&&/^[a-z][a-zA-Z0-9]{0,62}$/.test(d.module)&&
      /^[a-z][a-z0-9-]{0,69}$/.test(d.collection)&&/^[a-z][a-zA-Z0-9]{0,62}$/.test(d.purpose)&&
      Number.isInteger(d.timeoutMs)&&d.timeoutMs>=100&&d.timeoutMs<=5000&&issue.length===1&&issue[0].method==="PATCH"&&issue[0].from?.length===1&&issue[0].from[0]===b.release.approval&&issue[0].to?.length===1&&!issue[0].async&&b.actions&&!b.actions.includes("changeStatus"),
      "Choose a delegation register, a purpose, a timeout of 100–5000 ms and one issue command without a generic status endpoint.");
  }
  validateDeadlineSchedule(b, driver, m);
  validateScenarios(m, b.scenarios, b.workflowPolicy, driver);
  validateRuleLibrary(m, b.ruleLibrary, driver);
  if (b.existingTable !== undefined) {
    const t = b.existingTable;
    const identifier = (value) =>
      typeof value === "string" &&
      /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(value) &&
      !/^(?:pg_|kp_|information_schema$)/i.test(value);
    assert(
      (!driver || driver === "go:postgres") &&
        !m.iam &&
        m.domain !== "iam" &&
        !m.name.includes("/") &&
        only(t, ["schema", "table", "id", "version", "columns"]) &&
        [t.schema, t.table, t.id, t.version].every(identifier) &&
        t.columns &&
        typeof t.columns === "object" &&
        !Array.isArray(t.columns) &&
        Object.keys(t.columns).length === fields.size,
      "Choose a top-level Go PostgreSQL module and simple, non-reserved schema, table and column names.",
    );
    assert(
      fields.size > 0 &&
        fields.size <= 40 &&
        m.fields.every(
          (f) =>
            !f.array &&
            ["string", "text", "integer", "boolean", "uuid"].includes(f.type) &&
            !f.options?.unique &&
            !f.options?.index &&
            !f.numbering &&
            Object.hasOwn(t.columns, f.name) &&
            identifier(t.columns[f.name]),
        ) &&
        new Set([t.id, t.version, ...Object.values(t.columns)]).size === fields.size + 2,
      "Map 1–40 public text, integer, UUID or boolean fields to distinct columns. Remove generated indexes and numbering first.",
    );
    assert(
      only(b, ["existingTable", "actions", "bulk", "permissions", "basePath", "contextPolicy"]) &&
        b.bulk === false &&
        Array.isArray(b.actions) &&
        b.actions.length === 2 &&
        b.actions.includes("list") &&
        b.actions.includes("find"),
      "Use List and Find only. Remove workflow, writes, generated storage and custom actions before mapping.",
    );
  }
  if (b.relations !== undefined) {
    assert(b.storage === "relational" && b.relations && typeof b.relations === "object" && !Array.isArray(b.relations),
      "Declare named relations on a relational module.");
  }
  if (b.storage !== undefined) {
    assert(b.storage === "relational" && (!driver || ["go:postgres","go:sqlite","node:postgres","node:sqlite"].includes(driver)),
      "Relational storage needs PostgreSQL or SQLite.");
    const node = driver?.startsWith("node:");
    assert(!m.iam && m.domain !== "iam" &&
      new Set(m.fields.map(f => f.name.toLowerCase())).size === m.fields.length,
      "Use a non-IAM module and distinct column names, ignoring case.");
    assert(m.fields.length > 0 && m.fields.length <= 40 && m.fields.every(f =>
      /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(f.name) &&
      !f.array && !b.computed?.[f.name] &&
      !(node ? f.copy || f.options?.copy || f.copyOf || f.options?.copyOf : f.numbering) && !/^(?:kp_|id$|module$|version$)/i.test(f.name) &&
      (node && f.type === "number" || ["string","text","enum","integer","boolean","dateOnly","timestamp","uuid","ref","currency","country","ulid","decimal","percentage"].includes(f.type))),
      "Use 1–40 supported scalar columns without computed fields, arrays or reserved names.");
  }
  if (b.portal !== undefined) {
    const p = b.portal;
    assert((!driver || driver.startsWith("go:")) && only(p, ["version","title","columns","commands","timeline","dashboard","application","administration"]) &&
      p.version === 1 && typeof p.title === "string" && p.title.trim() === p.title &&
      p.title.length && [...p.title].length <= 80 && !/[\x00-\x1f\x7f]/.test(p.title) &&
      Array.isArray(p.columns) && p.columns.length && p.columns.length <= 24 &&
      new Set(p.columns).size === p.columns.length &&
      p.columns.every(k => fields.has(k) && !b.computed?.[k] && !fields.get(k).numbering && portalColumn(fields.get(k))),
      "Choose Go, a register title of up to 80 characters and 1–24 public scalar columns.");
    assert((p.application===undefined || typeof p.application==="string" && p.application.trim()===p.application &&
      p.application.length && [...p.application].length<=80 && !/[\x00-\x1f\x7f]/.test(p.application)) &&
      [p.dashboard,p.administration].every(v=>v===undefined || v===true),
      "Choose an application name up to 80 characters and supported register settings.");
    assert(p.timeline===undefined || p.timeline===true && b.auditTrail===true,"Enable audit history for this timeline.");
    if (p.commands !== undefined)
      assert(Array.isArray(p.commands) && new Set(p.commands).size === p.commands.length &&
        p.commands.every(k => typeof k === "string" && portalCommand(b.customActions?.[k])),
        "Choose distinct record transitions without inputs. Remove unavailable commands from the portal.");
    assert(!b.actions || (b.actions.includes("find") && b.actions.includes("list")),
      "Keep List and Find enabled for the register.");
  }
  if (b.workflowPolicy !== undefined)
    validateWorkflowPolicy(m, b.workflowPolicy, transitionsFor(m), b.customActions, driver);
  validateReplay(m, driver);
  if (b.auditTrail !== undefined)
    assert(
      b.auditTrail === true &&
        (!driver || ["go:postgres", "go:sqlite", "go:mysql", "go:mongodb"].includes(driver)) &&
        (!b.actions || b.actions.includes("find")),
      "Record history requires Go with PostgreSQL, SQLite, MySQL or MongoDB and the Find operation.",
    );
  if (b.basePath !== undefined)
    assert(segment(b.basePath), "Use one lowercase route segment with optional hyphens.");
  if (b.initialStatus !== undefined)
    assert(
      states.includes(b.initialStatus) && b.initialStatus !== "archived",
      "Choose a valid initial status.",
    );
  if (b.transitions !== undefined) {
    assert(
      only(b.transitions, states) && states.length && states.every((s) => known(b.transitions[s], states)),
      "Specify all source statuses and choose valid destinations.",
    );
  }
  if (b.bulk !== undefined)
    assert(typeof b.bulk === "boolean", "Choose whether to expose bulk operations.");
  if (b.actions !== undefined)
    assert(
      known(b.actions, defaultOperations(m)) && (b.actions.length || b.bulk === false),
      "Choose a supported endpoint or disable bulk operations as well.",
    );
  const perms = [...new Set(operations.map(permissionOf))];
  validateDocumentOperations(m, driver);
  if (b.permissions !== undefined)
    assert(
      only(b.permissions, perms) &&
        Object.values(b.permissions).every(
          (p) => typeof p === "string" && p.length <= 128 && permissionName.test(p),
        ),
      "Use a scoped permission such as invoice:read.",
    );
  if (b.indexes !== undefined) {
    assert(Array.isArray(b.indexes) && b.indexes.length <= 32, "Use at most 32 indexes.");
    const support = indexSupport(driver);
    assert(
      !b.indexes.length || support !== "unsupported",
      "This adapter does not support composite indexes.",
    );
    const seen = new Set();
    for (const item of b.indexes) {
      assert(
        only(item, ["fields", "options"]) &&
          object(item.fields) &&
          Object.keys(item.fields).length >= 1 &&
          Object.keys(item.fields).length <= 8 &&
          (item.options === undefined ||
            (only(item.options, ["unique"]) &&
              Object.values(item.options).every((v) => typeof v === "boolean"))),
        "Choose up to eight index columns.",
      );
      for (const [name, direction] of Object.entries(item.fields)) {
        assert(
          indexable(fields.get(name), m) && [1, -1].includes(direction),
          "Choose a scalar index field and sort direction.",
        );
      }
      const signature = JSON.stringify(item.fields);
      assert(!seen.has(signature), "An index with those columns already exists.");
      seen.add(signature);
    }
  }
  if (b.computed !== undefined) {
    assert(object(b.computed), "Check the calculated fields.");
    orderedFormulas(fields, b.computed, m);
  }
  if (b.customActions !== undefined) {
    assert(object(b.customActions) && Object.keys(b.customActions).length <= 32, "Use at most 32 actions.");
    const routes = new Set(),
      events = new Set();
    for (const [name, a] of Object.entries(b.customActions)) {
      assert(
        /^[a-z][A-Za-z0-9]{0,62}$/.test(name) &&
          ![...operations, "lookup", "read", "prototype", "constructor", "toString"].includes(name) &&
          !/^bulk[A-Z]/.test(name),
        "Use a unique camelCase name for the action.",
      );
      assert(object(a) && segment(a.path), "Choose a path with one lowercase segment.");
      const records = a.builtin === "records",
        query = records || ["workflow", "transitions"].includes(a.builtin),
        publish = a.builtin === "publish";
      if (a.builtin !== undefined) {
        assert(
          only(a, [
            "from",
            "to",
            "method",
            "path",
            "permission",
            "event",
            "target",
            "builtin",
            ...(records ? ["projection"] : []),
          ]) &&
            Array.isArray(a.from) &&
            Array.isArray(a.to) &&
            !a.from.length &&
            !a.to.length &&
            ((query &&
              a.target === "query" &&
              a.method === "GET" &&
              a.event === undefined &&
              (records || states.length)) ||
              (publish && a.target === "collection" && a.method === "POST")),
          "Choose a record query, workflow query on a module with statuses, or collection event.",
        );
        if (records) projectionInput(a.projection, fields, b.actions || defaultOperations(m), m);
      } else {
        assert(
          only(a, ["from", "to", "method", "path", "permission", "event", "input", "set", "replaySeconds"]) &&
            ["POST", "PATCH"].includes(a.method),
          "Choose a record action path and method.",
        );
      }
      if (!query)
        assert(
          typeof a.event === "string" &&
            /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(a.event) &&
            a.event.length <= 96 &&
            !events.has(a.event),
          "Choose a unique event such as INVOICE_PAID.",
        );
      assert(
        typeof a.permission === "string" && permissionName.test(a.permission) && a.permission.length <= 128,
        "Choose an explicit permission for each action.",
      );
      if (!a.builtin) {
        if (a.replaySeconds !== undefined) {
          assert((!driver || ["go:sqlite","go:postgres","go:mysql","go:mongodb"].includes(driver)) && !m.iam && m.domain !== "iam" &&
            !(b.release?.delegation && a.to?.includes(b.release.granted)) &&
            Number.isInteger(a.replaySeconds) && a.replaySeconds >= 1 && a.replaySeconds <= 86400,
            "Use 1 to 86,400 seconds on a non-delegated Go record action with PostgreSQL, SQLite, MySQL or MongoDB.");
        }
        validateAssignments(m, a, fields);
        assert(
          known(a.from, states) &&
            known(a.to, states) &&
            !a.from.includes("archived") &&
            (a.to.length === 0
              ? Object.keys(a.set || {}).length > 0
              : a.from.length &&
                a.to.length === 1 &&
                !a.to.includes("archived") &&
                !a.to.includes(b.initialStatus || states[0]) &&
                a.from.every((s) => s !== a.to[0] && transitionsFor(m)[s]?.includes(a.to[0]))),
          "Allow the " + name + " transition in the workflow first.",
        );
      }
      const route = a.method + " " + a.path;
      assert(!routes.has(route), "Action paths must be unique per method.");
      routes.add(route);
      if (!query) events.add(a.event);
    }
  }
  if (states?.length && !m.lockedViews?.some((k) => ["actions", "workflow", "endpoints"].includes(k))) {
    const reach = new Map();
    for (const f of m.fields) {
      const n = f.type === "sequence" && f.numbering;
      if (!n) continue;
      for (const status of [n.reserveUntil, n.voidOn]) {
        if (!status || !states.includes(status)) continue;
        const stop = status === n.reserveUntil ? n.voidOn : undefined;
        if (!reach.has(stop)) reach.set(stop, workflowReachable(m, stop));
        assert(
          reach.get(stop).has(status),
          f.name +
            " needs a reachable transition to " +
            status +
            ". Check status endpoints and action-owned destinations.",
        );
      }
    }
  }
}
export function applyBehavior(spec, raw, database = "mongodb") {
  const behavior = JSON.parse(raw);
  if (behavior?.publication === true && !spec.statuses) spec.statuses = ["draft", "published", "archived"];
  const fields = Object.entries(spec.fields).map(([name, f]) => ({ ...f, name }));
  validateBehavior({ name: spec.name, domain: spec.domain, iam: spec.iam, behavior, fields, statuses: spec.statuses || [] }, "node:" + database);
  const { computed, publication, ...rules } = behavior;
  if (publication) {
    rules.lockPublished = true;
    rules.customActions = { ...rules.customActions, ...nodePublicationActions() };
  }
  for (const action of Object.values(rules.customActions || {})) {
    if (action.builtin) {
      delete action.to;
      delete action.from;
    }
  }
  Object.assign(spec, rules);
  for (const [name, formula] of Object.entries(computed || {})) spec.fields[name].computed = formula;
}
