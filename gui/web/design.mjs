import { validateBehavior, consumerReviewGrants, validateScopedLink, validateRelatedTarget, workflowRelatedFields } from "./domain.mjs";
import { validateOptions, scopeChoices, scopeError, checkReferenceRequirements, checkConditions, hasConditions, conditionKinds, conditionShape } from "./field-options.mjs";

export const projectModel = await import("./project-model.mjs").catch(error => {
  if (!/^https?:/.test(import.meta.url)) throw error;
  return null;
});
function projectDefinition(d, savedDraft) {
  if (!projectModel) throw Error("Restart the local builder to open a project architecture.");
  return projectModel.validateArchitecture(d.architecture, projectModel.ownersOf(d), d.modules, moduleNaming, savedDraft);
}

// Older running checkout hosts can serve updated editor files before they
// know about this asset. Keep their drafts accessible for Save design.
const naming = await import("../../templates/core/utils/inflection.js").then(
  (module) => module.default,
  (error) => {
    if (!/^https?:/.test(import.meta.url)) throw error;
    return null;
  },
);
const publicNames = await import("./public-field-name.mjs").catch(error => {
  if (!/^https?:/.test(import.meta.url)) throw error;
  return null;
});

export const namingAvailable = Boolean(naming);

export function moduleNaming({ name, singular, plural, generatedId }) {
  const leaf = name.split("/").at(-1);
  if (generatedId !== undefined && (singular !== undefined || typeof generatedId !== "string" || !/^[A-Za-z][A-Za-z0-9]{0,126}Id$/.test(generatedId)))
    throw Error("Keep the saved module identity unchanged.");
  if (!naming) {
    if (plural !== undefined || singular !== undefined) throw Error("Restart the local builder to use custom module names.");
    return generatedId ? { key: generatedId } : {};
  }
  if (!identifier.test(leaf) || reserved.has(leaf)) return {};
  if (singular !== undefined && (typeof singular !== "string" || !identifier.test(singular) ||
      reserved.has(singular) || singular === "prototype"))
    throw Error("Start the singular name with a letter. Use up to 63 letters or digits and avoid reserved names.");
  const base = naming.normalizeEntityName(leaf, { singular });
  if (singular !== undefined && (reserved.has(base.camelSingular) || base.camelSingular === "prototype"))
    throw Error("Choose a different singular name. This name is reserved.");
  if (singular !== undefined && !publicNames) throw Error("Restart the local builder to check the singular name.");
  if (singular !== undefined && !publicNames.publicName(base.camelSingular))
    throw Error("Choose a public singular name. IAM and credential names cannot identify records in a workspace.");
  // Match both CLIs. An explicit singular opts out of automatic plural repair.
  const automatic = singular === undefined && base.singular === base.plural ? leaf + "Entries" : undefined;
  if (plural !== undefined && (typeof plural !== "string" || !/^[A-Za-z][A-Za-z0-9]{0,69}$/.test(plural)))
    throw Error("Start the plural name with a letter. Use up to 70 letters or digits.");
  const override = plural ?? automatic;
  const resolved = override ? naming.normalizeEntityName(leaf, { singular, plural: override }) : base;
  if (resolved.singular.toLowerCase() === resolved.plural.toLowerCase())
    throw Error("Use a plural name different from " + base.camelSingular + (singular ? "." : ", or leave it blank."));
  // A saved definition owns its ID. Its authored naming options stay private.
  return { automatic, override, path: resolved.kebabPlural, plural: resolved.camelPlural, key: generatedId ?? resolved.idField };
}

// The preview and Node host share the exact argument lists. Never execute a shell string.
export function commands(d) {
  const create =
    d.runtime === "go"
      ? ["new", d.name, "--db", d.database, ...(d.enterprise ? ["--enterprise"] : [])]
      : ["create-project", d.name, "--db", d.database];
  return [
    create,
    ...d.modules.map((m) => {
      const { override } = moduleNaming(m);
      return [
        ...(m.name.includes("/") ? ["add-sub-module", parentModule(m.name), m.name.split("/").at(-1)] : ["add-module", m.name]),
        ...(m.singular ? ["--singular", m.singular] : []),
        ...(override ? ["--plural", override] : []),
        ...(m.domain ? ["--domain", m.domain] : []),
        ...(m.fields ? ["--fields", m.fields] : []),
        ...(m.options ? ["--field-options", JSON.stringify(m.options)] : []),
        ...(m.behavior ? ["--module-options", JSON.stringify(m.behavior)] : []),
        ...(m.files ? ["--files"] : []),
        ...(m.statuses ? ["--statuses", m.statuses] : []),
      ];
    }),
    ...(d.iam === "embedded" ? [["add-iam"]] : []),
  ];
}

export const databases = {
  postgres: "PostgreSQL",
  sqlite: "SQLite",
  mongodb: "MongoDB",
  mysql: "MySQL",
  sqlserver: "SQL Server",
  oracle: "Oracle",
};
export const nodeDatabases = { mongodb: "MongoDB", postgres: "PostgreSQL", mysql: "MySQL", sqlite: "SQLite" };
export const common = [
  "string",
  "text",
  "email",
  "number",
  "integer",
  "boolean",
  "date",
  "enum",
  "object",
  "json",
  "ref",
  "objectId",
  "attachment",
  "actor",
];
export const exact = ["decimal", "money", "quantity", "percentage"];
export const managed = ["file", "image", "document"];
export const types = [
  ...common,
  ...exact,
  "currency",
  "bigInteger",
  "uuid",
  "ulid",
  "dateOnly",
  "timeOnly",
  "timestamp",
  "duration",
  "dateRange",
  "phone",
  "url",
  "country",
  "address",
  "coordinates",
  "localizedText",
  "geometry",
  ...managed,
  "polymorphicRef",
  "richText",
  "secret",
  "encrypted",
  "sequence",
];
export const scalarOnly = [...managed, "secret", "encrypted", "sequence", "polymorphicRef"];
export function available(d, depth) {
  const topLevel = [...scalarOnly, "ref"];
  return types.filter((t) => (!depth || !topLevel.includes(t)) && (depth < 8 || t !== "object"));
}
export function numberingOptions(n = {}) {
  return [
    n.gapless && "gapless",
    n.reserveUntil && "reserveUntil:" + n.reserveUntil,
    n.voidOn && "voidOn:" + n.voidOn,
  ]
    .filter(Boolean)
    .join(",");
}
function validNumbering(n) {
  return (
    n &&
    typeof n === "object" &&
    !Array.isArray(n) &&
    Object.entries(n).every(([name, value]) =>
      name === "gapless"
        ? typeof value === "boolean"
        : ["reserveUntil", "voidOn"].includes(name) && typeof value === "string" && key.test(value),
    )
  );
}
export function checkNumbering(n, statuses, initial = statuses[0]) {
  if (!validNumbering(n)) throw Error("Check the numbering options.");
  if (n.reserveUntil && n.reserveUntil === n.voidOn)
    throw Error("Choose different statuses for issuing and voiding.");
  for (const status of [n.reserveUntil, n.voidOn]) {
    if (status && (status === "archived" || status === initial || !statuses.includes(status)))
      throw Error("Choose a non-initial, active status instead of " + status + ".");
  }
}
export function declarations(fields) {
  return fields
    .map((f) => {
      const arg =
        f.type === "object"
          ? declarations(f.properties)
          : f.type === "sequence"
            ? numberingOptions(f.numbering)
            : ["enum", "ref", "objectId", "polymorphicRef", ...exact].includes(f.type)
              ? f.arg
              : "";
      return (
        f.name + ":" + f.type + (arg ? "(" + arg + ")" : "") + (f.array ? "[]" : "") + (f.required ? "!" : "")
      );
    })
    .join(",");
}
export const field = (name = "", type = "string", required = false) => ({
  name,
  type,
  required,
  array: false,
  arg: "",
});
const maxModulePath = 127;
export const parentModule = name => name.slice(0, Math.max(0, name.lastIndexOf("/")));
export const generatedDirectory = /^(controllers|docs|entities|events|handlers|models|policies|repositories|routes|tests|validators)$/i;
// A bare path identifies a parent only when it is unique in this picker.
// For repeated names the service belongs to the choice, never to the path.
export function parentChoices(design, eligible) {
  const parents = design.modules.filter(m => m.name.length + 2 <= maxModulePath && eligible(m));
  const names = new Set(), repeated = new Set();
  for (const m of parents) {
    if (names.has(m.name)) repeated.add(m.name);
    names.add(m.name);
  }
  return new Map(parents.map(m => [
    repeated.has(m.name) ? (m.service || design.name) + " · " + m.name : m.name, m
  ]));
}
export const moduleSpec = (name) => ({ name, domain: "", fields: [], statuses: [] });
export const blank = () => ({
  version: 1,
  name: "",
  runtime: "go",
  database: "postgres",
  nodeDatabase: "mongodb",
  enterprise: false,
  modules: [],
});

export function starter() {
  const product = moduleSpec("product");
  product.fields = [
    field("name", "string", true),
    field("sku", "string", true),
    field("price", "number", true),
    field("stock", "integer", true),
    field("description", "text"),
  ];
  product.statuses = ["draft", "active", "archived"];
  const category = moduleSpec("category");
  category.fields = [
    field("name", "string", true),
    field("code"),
    field("description", "text"),
    field("visible", "boolean"),
  ];
  const supplier = moduleSpec("supplier");
  supplier.fields = [
    field("name", "string", true),
    field("email", "email"),
    field("phone"),
    field("address", "text"),
  ];
  return { ...blank(), name: "inventory-api", modules: [product, category, supplier] };
}

// Check before projecting a new architecture. Projection intentionally removes
// owners that disappeared, including a standalone IAM service moved in-process.
function checkSetupOwners(d) {
  if (!projectModel || !d.architecture?.services?.some(s => s?.setup)) return;
  const active = new Map(projectModel.ownersOf(d).map(owner => [owner.name, owner]));
  for (const {name, setup} of d.architecture.services) {
    if (!setup) continue;
    const owner = active.get(name);
    if (!owner || setup.generator !== (owner.runtime === "go" ? "kimepop-go" : "kimepop") ||
        owner.database !== setup.database)
      throw Error("The service " + name + " has a portable setup. Remove its environments in Project catalogue → Inspect before changing its runtime, database or ownership.");
  }
}

export function checkProject(d) {
  if (!/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(d.name))
    throw Error("Start the project name with a letter. Use up to 63 letters, digits or hyphens.");
  if (
    d.modules?.some((m) => typeof m.service === "string" && m.service.toLowerCase() === d.name.toLowerCase())
  )
    throw Error("Choose a project name distinct from its other services.");
  if (!Object.hasOwn(databases, d.database) || !Object.hasOwn(nodeDatabases, d.nodeDatabase))
    throw Error("Choose a supported database.");
  if (d.enterprise && !["postgres", "sqlite"].includes(d.database))
    throw Error("Choose PostgreSQL or SQLite for enterprise services.");
  checkSetupOwners(d);
}

// The project's slug also names the primary service. Project the new name
// onto the existing identities before architectureFor matches rows by name.
// The caller presents all contract changes together before committing.
export function projectRename(design, next) {
  const old = design.name;
  if (!design.architecture || next.name === old) return [];
  if (!projectModel) throw Error("Restart the local builder to edit the project architecture.");
  const graph = structuredClone(design.architecture);
  const primary = graph.services.find(s => s.name === old);
  if (!primary) throw Error("Review the primary service in Architecture before renaming the project.");
  primary.name = next.name;
  if (primary.label === old) primary.label = next.name;
  if (primary.unit === old) primary.unit = next.name;
  if (graph.project.name === old) graph.project.name = next.name;
  for (const item of [...graph.resources, ...graph.requirements])
    if (item.service === old) item.service = next.name;

  // A follow-up or compensation may precede the delivery it references.
  // Propagate each revision once, even when both endpoints are affected.
  const dependents = new Map();
  const changed = new Set();
  for (const link of graph.integrations) {
    for (const key of ["source", "target"]) {
      if (link[key] !== old) continue;
      link[key] = next.name;
      changed.add(link);
    }
    for (const key of ["afterDelivery", "compensates"]) {
      if (!link[key]) continue;
      if (!dependents.has(link[key])) dependents.set(link[key], []);
      dependents.get(link[key]).push({ link, key });
    }
  }
  const bound = new Map(graph.requirements.filter(r => r.implementation?.dependency)
    .map(r => [r.implementation.dependency, r.id]));
  for (const link of changed) {
    const previous = link.id + "@" + link.version;
    const requirement = bound.get("integration:" + previous);
    if (requirement)
      throw Error("Requirement " + requirement + " links reviewed files to " + previous +
        ". Review and unlink that version before changing the project name.");
    if (link.version >= 999999)
      throw Error("Contract " + link.id + " is at its version limit. Review it in Architecture before changing the project name.");
    link.version++;
    for (const entry of dependents.get(previous) || []) {
      entry.link[entry.key] = link.id + "@" + link.version;
      changed.add(entry.link);
    }
  }
  const proposed = projectModel.architectureFor({ ...next, architecture: graph });
  projectModel.checkContractRevision(design.architecture.integrations, proposed.integrations);
  projectDefinition({ ...next, architecture: proposed }, design.architecture);
  next.architecture = proposed;
  return [...changed];
}

const reserved = new Set(
  "constructor toString hasOwnProperty valueOf isPrototypeOf propertyIsEnumerable toLocaleString id status isArchived archivedAt archivedBy archiveReason createdAt createdBy lastModifiedAt lastModifiedBy version metadata".split(
    " ",
  ),
);
const identifier = /^[A-Za-z][A-Za-z0-9]{0,62}$/;
const key = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;

// Build this lookup per validation. Keeping it across edits would let a move,
// rename or runtime switch resolve a reference against the wrong service.
function moduleDirectory(d) {
  const profiles = new Map(d.serviceProfiles?.map((p) => [p.name, p]));
  const groups = new Map(), first = new Map(), globalNames = new Map();
  for (const m of d.modules) {
    const service = m.service || d.name;
    if (!groups.has(service)) groups.set(service, {
      design: withProfile(d, profiles.get(service)),
      modules: new Map(),
      models: new Set(),
      // Without explicit architecture identity, legacy designs require
      // distinct module names throughout the workspace.
      names: d.architecture ? new Map() : globalNames,
    });
    const group = groups.get(service);
    if (!first.has(m.name)) first.set(m.name, m);
    if (!group.modules.has(m.name)) group.modules.set(m.name, m);
    for (const model of modelKeys(m)) group.models.add(model);
    const key = m.name.toLowerCase();
    group.names.set(key, group.names.has(key) ? null : m);
  }
  return { first, local: (m) => groups.get(m.service || d.name) };
}

// Imports can include unfinished fields. Validate the module identities
// before offering to replace a draft, without requiring a full build plan.
export function checkDesignModules(d) {
  const directory = moduleDirectory(d);
  for (const m of d.modules) checkModuleName(d, m, m, directory);
}

export function checkModule(d, m, current) {
  checkModuleName(d, m, current);
  if (!current?.generatedId) {
    checkNewEntities({ ...d, modules: [...d.modules.filter(other => other !== current), m] }, new Set([m]));
  }
}

function checkModuleName(d, m, current, directory) {
  const parts = m.name.split("/");
  const group = directory?.local(m);
  if ((group?.design || serviceDesign(d, m)).runtime === "go") {
    const blocked = parts.find((part) => part === "vendor" || part === "testdata");
    if (blocked) throw Error(blocked + " is reserved by Go. Choose another module name.");
  }
  const parent = parentModule(m.name);
  if (m.name.length > maxModulePath) throw Error("Keep the full module path within 127 characters.");
  if (parts.some((part) => !identifier.test(part) || reserved.has(part)))
    throw Error(
      "Use a module name starting with a letter and up to 63 letters or digits. Avoid reserved names.",
    );
  if (
    parent &&
    (!(directory ? directory.first.has(parent) : d.modules.some((p) => p.name === parent)) ||
      generatedDirectory.test(parts.at(-1)))
  ) {
    throw Error("Choose an existing parent and a child name outside the generated directories.");
  }
  if (m.domain && !identifier.test(m.domain))
    throw Error("Use letters and digits for the domain, starting with a letter.");
  if (m.domain === "iam" && current?.domain !== "iam")
    throw Error("IAM manages its own modules. Choose another domain.");
  moduleNaming(m);
  const key = m.name.toLowerCase();
  const duplicate = group ? group.names.get(key) !== current : d.modules.some((other) =>
    other !== current && (!d.architecture || (other.service || d.name) === (m.service || d.name)) &&
    key === other.name.toLowerCase());
  if (duplicate) throw Error("This module name is already in use.");
  if (parent && !(group ? group.modules.has(parent) :
      d.modules.some(p => p.name === parent && (p.service || d.name) === (m.service || d.name))))
    throw Error("Parent and child modules belong in the same service.");
}

export function issuerDefault(runtime, consumerDatabase) {
  if (projectModel?.issuerDefault) return projectModel.issuerDefault(runtime, consumerDatabase);
  // Keep old running builders usable until their model asset is upgraded.
  return runtime === "node" ? "mongodb" : consumerDatabase === "sqlite" ? "sqlite" : "postgres";
}

// Drafts describe the preset explicitly. A saved project contains the
// generated modules instead. Partial ownership is not an installed issuer.
export function ownsIdentity(design, workspace) {
  return workspace
    ? ["users", "roles", "sessions"].every((name) =>
        design.modules.some((m) => m.name === name && m.domain === "iam"),
      )
    : design.iam === "embedded";
}

function checkIssuerRuntime(d) {
  if (
    d.iamDatabase !== undefined &&
    (d.iam !== "standalone" ||
      d.enterprise ||
      typeof d.iamDatabase !== "string" ||
      !Object.hasOwn(nodeDatabases, d.iamDatabase))
  )
    throw Error("Choose a supported database for standalone identity.");
  if (
    d.iamRuntime !== undefined &&
    (d.iam !== "standalone" ||
      d.enterprise ||
      !((d.iamRuntime === "go" && d.runtime === "node") || (d.iamRuntime === "node" && d.runtime === "go")))
  )
    throw Error("Choose a different issuer runtime only for standalone identity.");
}

// A service follows the project's settings until it has an explicit profile.
// Profiles contain no paths or credentials, and only apply to owned modules.
function checkServiceProfiles(d) {
  const list = d.serviceProfiles;
  if (list === undefined) return;
  if (!Array.isArray(list)) throw Error("Check the service profiles in this design.");
  if (d.enterprise && list.length)
    throw Error("Enterprise services must use the project runtime and database.");
  const owned = new Set(d.modules.map((m) => m.service));
  const seen = new Set();
  for (const profile of list) {
    if (
      !profile ||
      typeof profile !== "object" ||
      Array.isArray(profile) ||
      Object.keys(profile).sort().join(" ") !== "database name runtime"
    )
      throw Error("Choose a name, runtime and database for each independent service.");
    const { name, runtime, database } = profile;
    if (
      typeof name !== "string" ||
      !/^[a-zA-Z][a-zA-Z0-9-]{0,62}$/.test(name) ||
      name.toLowerCase() === d.name.toLowerCase() ||
      seen.has(name.toLowerCase()) ||
      !owned.has(name) ||
      !["go", "node"].includes(runtime) ||
      typeof database !== "string" ||
      !Object.hasOwn(runtime === "go" ? databases : nodeDatabases, database)
    )
      throw Error("Check the owner, runtime and database of each independent service.");
    seen.add(name.toLowerCase());
  }
}

export function serviceDesign(d, m) {
  const profile = m?.service && d.serviceProfiles?.find((p) => p.name === m.service);
  return withProfile(d, profile);
}
// Resolve the stored field, even when inspection starts at the incoming
// end of a link. The same module name may exist in several services.
export function referenceDetails(design, field, owner = design.modules.find((m) => m.fields.includes(field))) {
  const profile = serviceDesign(design, owner);
  const go = profile.runtime === "go";
  const checked = field.options?.check !== false;
  const db = { postgres: "PostgreSQL", sqlite: "SQLite" }[go ? profile.database : profile.nodeDatabase];
  const native = db && owner?.behavior?.storage === "relational" &&
    field.type === "ref" && checked && !field.array && field.options?.onDelete !== "allow";
  const enforcement = !checked ? "Target lookup disabled" : native
    ? (go ? "Go" : "Node.js") + " validation and " + db + " foreign key"
    : (go ? "Go" : "Node.js") + " validation";
  const type = field.array ? "Array of string IDs" : "One string ID";
  return { type, enforcement };
}
function withProfile(d, profile) {
  if (!profile) return d;
  const { runtime, database } = profile;
  return { ...d, runtime, [runtime === "go" ? "database" : "nodeDatabase"]: database };
}

// Remove a service's settings together with its last module. Do this on
// intentional editor moves only. Imported stale profiles must be rejected.
export function pruneProfiles(design) {
  if (!design.serviceProfiles) return;
  design.serviceProfiles = design.serviceProfiles.filter((p) =>
    design.modules.some((m) => m.service === p.name),
  );
  if (!design.serviceProfiles.length) delete design.serviceProfiles;
}

// Read data only. Never evaluate an uploaded spec, accept CLI arguments or load project files.
export const designBytes = 16 << 20;
// The declaration budget counts every property. Only an individual nested
// object has the smaller direct-child limit.
export function canAddField(fields, properties = null) {
  if (properties && properties.length >= 64) return false;
  let remaining = 256;
  function consume(list) {
    remaining -= list.length;
    return remaining > 0 && list.every(f => f.type !== "object" || !f.properties || consume(f.properties));
  }
  return consume(fields);
}
// Older source exports only recorded the editor lock for a module with
// actions: []. Omission otherwise means "mount all standard routes".
// Keep that legacy projection closed when creating a new service.
function protectEndpointLock(m) {
  if (!m.lockedViews?.includes("endpoints") || m.behavior?.actions !== undefined) return m;
  return {...m, behavior:{...m.behavior, actions:[], bulk:false}};
}

// Field names can describe protected values. A design must never supply the
// credential itself, even through a nested ordinary string with a fixed default.
const privateKey = /^(?:env|environment|credentials?|password|passphrase|(?:client|jwt)?secret|(?:access|refresh|api)?token|authorization|apiKey|privateKey|databaseUrl|mongoUri|connectionString|session)$/i;
const privateField = /(?:password|passphrase|secret|token|privatekey|apikey|credential|authorization|keymaterial|^cookie$|^otp$)/i;
export const privateMaterial = /-----BEGIN [A-Z ]*PRIVATE KEY|bearer\s+\S+|(?:password|passphrase|secret|access[_-]?token|api[_-]?key|authorization)\s*[:=]\s*\S+|:\/\/[^/\s]+:[^/\s]+@|eyJ[\w-]+\.eyJ[\w-]+\./i;
export function checkPortableValues(d) {
  const message = "Remove private settings and sensitive defaults. Keep credentials in the service environment.";
  function keys(obj) {
    if (obj && Object.keys(obj).some(k => privateKey.test(k.replaceAll("_", "")))) throw Error(message);
  }
  function fields(list, depth, managedUsers = false) {
    if (!Array.isArray(list) || depth > 8) return;
    for (const f of list) {
      keys(f);
      // Both IAM presets include this public policy flag. Its boolean
      // default describes the next sign-in and contains no password.
      const changeFlag = managedUsers && f?.name === "mustChangePassword" &&
        f.type === "boolean" && !f.array && typeof f.options?.default === "boolean";
      if (Object.hasOwn(f?.options || {}, "default") &&
        (f.options.sensitive || /^(secret|encrypted)$/.test(f.type) ||
          (!changeFlag && privateField.test(String(f.name).replaceAll("_", ""))) ||
          (typeof f.options.default === "string" && privateMaterial.test(f.options.default)))) throw Error(message);
      if (f?.properties) fields(f.properties, depth + 1);
    }
  }
  keys(d);
  if (Array.isArray(d?.modules)) for (const m of d.modules) {
    keys(m);
    fields(m?.fields, 0, m?.name === "users" && m.domain === "iam");
  }
}

export function readDesign(json, defaults, { source = false } = {}) {
  if (json.length > designBytes || new TextEncoder().encode(json).length > designBytes)
    throw Error("Choose a design up to 16 MiB.");
  const d = JSON.parse(json);
  checkPortableValues(d);
  if (d?.version === 1 && !Object.hasOwn(d,"nodeDatabase")) {
    d.nodeDatabase = "mongodb";
    if (d.runtime === "node" && Array.isArray(defaults)) defaults.push("Node.js database · MongoDB");
  }
  const str = (x) => typeof x === "string" && x.length <= 63;
  const bool = (x) => typeof x === "boolean";
  const validFields = (fields, depth = 0) =>
    depth <= 8 &&
    Array.isArray(fields) &&
    // Earlier starter forms allowed the entire generator budget at the
    // module root. Preserve these designs and the existing property limit.
    fields.length <= (depth ? 64 : 256) &&
    fields.every(
      (f) =>
        str(f?.name) &&
        types.includes(f.type) &&
        typeof f.arg === "string" &&
        // A reference list shares the field declaration budget with all other fields.
        f.arg.length <= (f.type === "polymorphicRef" ? 8192 : 512) &&
        (f.options === undefined ||
          (f.options &&
            typeof f.options === "object" &&
            !Array.isArray(f.options) &&
            Object.entries(f.options).every(
              ([key, value]) =>
                conditionKinds.includes(key) ? !depth && conditionShape(value) :
                (key === "status"
                  ? !depth && f.type === "ref" && Array.isArray(value) && value.length > 0 &&
                    value.every(str) && value.join(",").length <= 1024
                  : ["number", "boolean", "string"].includes(typeof value)) ||
                (key === "default" &&
                  ["money", "quantity"].includes(f.type) &&
                  value &&
                  typeof value === "object" &&
                  !Array.isArray(value) &&
                  Object.keys(value).length === 2 &&
                  (f.type === "money" ? ["amount", "currency"] : ["value", "unit"]).every((k) =>
                    str(value[k]),
                  )),
            ))) &&
        (f.numbering === undefined || (f.type === "sequence" && validNumbering(f.numbering))) &&
        bool(f.required) &&
        bool(f.array) &&
        (f.type !== "object" || validFields(f.properties, depth + 1)),
    );
  if (
    d?.version !== 1 ||
    !["go", "node"].includes(d.runtime) ||
    !str(d.database) ||
    !Object.hasOwn(databases, d.database) ||
    !str(d.nodeDatabase) ||
    !Object.hasOwn(nodeDatabases, d.nodeDatabase) ||
    !str(d.name) ||
    !bool(d.enterprise) ||
    !Array.isArray(d.modules) ||
    !d.modules.every(
      (m) =>
        typeof m?.name === "string" &&
        m.name.length <= maxModulePath &&
        str(m.domain) &&
        Array.isArray(m.statuses) &&
        m.statuses.length <= 32 &&
        m.statuses.every(str) &&
        validFields(m.fields),
    )
  ) {
    throw Error("Choose a Kimepop design saved by this editor.");
  }
  checkIssuerRuntime(d);
  if (d.iam === "standalone" && d.iamDatabase === undefined && Array.isArray(defaults)) {
    const selected = d.runtime === "node" ? d.nodeDatabase : d.database;
    defaults.push("Identity database · " + databases[issuerDefault(d.iamRuntime ?? d.runtime, selected)]);
  }
  checkServiceProfiles(d);
  for (const m of d.modules) {
    if (m.generatedId !== undefined && !source) {
      // A separate imported copy owns its naming. Convert the public ID to
      // a normal flag so a fresh generation cannot silently use the folder.
      moduleNaming(m);
      const singular = m.generatedId.slice(0, -2);
      delete m.generatedId;
      if (!naming) throw Error("Restart the local builder to import a custom singular name.");
      const base = naming.normalizeEntityName(m.name.split("/").at(-1), { singular });
      if (base.camelSingular !== singular) throw Error("Check the saved record identifier.");
      m.singular = singular;
      if (m.plural === undefined && base.singular === base.plural)
        m.plural = singular + "Entries";
    }
    if (m.plural !== undefined || m.singular !== undefined || m.generatedId !== undefined) moduleNaming(m);
    if (m.lockedViews !== undefined && !Array.isArray(m.lockedViews)) throw Error("Invalid editor locks.");
    if (m.behavior !== undefined) validateBehavior(m);
  }
  d.modules = d.modules.map(protectEndpointLock);
  if (d.architecture !== undefined) projectDefinition(d, d.architecture);
  return d;
}

export function relatedModules(design, source, includeSelf = true) {
  const targets = design.modules.filter(
    (m) => m !== source && (m.service || design.name) === (source.service || design.name),
  );
  // Preserve the first peer as the default. A same-module link is an
  // explicit picker choice, never an accidental drop on the origin card.
  if (includeSelf && design.modules.includes(source) && source.domain !== "iam") targets.push(source);
  return targets;
}

export function canLinkTarget(m) {
  return m.domain !== "iam" && !m.lockedViews?.includes("endpoints") &&
    (!m.behavior?.actions || m.behavior.actions.includes("find"));
}
export const referenceTitle = (source, target) =>
  target.name + (target === source ? " · This module" : "");

// The same module and field names may exist in unrelated services. Check
// only the service that owns this record, including an inline editor copy.
function relationshipUse(design, m, matches) {
  const owner = m.service || design?.name;
  for (const source of design?.modules || [m]) {
    if ((source.service || design?.name) !== owner) continue;
    const field = source.fields.find(f => f.type === "ref" && f.options && matches(f, source));
    if (field) return source.name + "." + field.name;
  }
}
// Resolve stored references within one service. Cross-service dependencies
// are contracts, never permission to follow another owner's private tables.
export function moduleImpact(design, current) {
  const owner = current.service || design.name;
  const inbound = new Map();
  const add = (target, edge) => {
    if (!inbound.has(target)) inbound.set(target, []);
    inbound.get(target).push(edge);
  };
  for (const source of design.modules) {
    if ((source.service || design.name) !== owner) continue;
    const slash = source.name.lastIndexOf("/");
    if (slash > 0) add(source.name.slice(0, slash), { source, label: source.name, child: true });
    const visit = (fields, path, parentIndex) => {
      for (const [i, f] of fields.entries()) {
        const label = path + "." + f.name;
        const index = parentIndex ?? i;
        if (["ref", "polymorphicRef"].includes(f.type)) {
          for (const target of new Set((f.arg || "").split(",")))
            add(target, { source, label, index });
        }
        if (f.properties) visit(f.properties, label, index);
      }
    };
    visit(source.fields, source.name);
  }
  const direct = [], indirect = [], contracts = [];
  const queue = [current.name], seen = new Set(queue);
  for (const target of queue) {
    for (const edge of inbound.get(target) || []) {
      if (edge.source === current) continue;
      const name = edge.source.name;
      if (target === current.name) direct.push(edge);
      else if (!seen.has(name)) indirect.push({ ...edge, via: target });
      if (seen.has(name)) continue;
      seen.add(name);
      queue.push(name);
    }
  }
  const a = design.architecture;
  if (a) {
    const resource = a.resources.find(r => r.name === current.name && r.service === owner);
    for (const link of a.integrations || [])
      if ((link.source === owner && link.sourceModule === current.name) ||
          (link.target === owner && link.targetModule === current.name)) contracts.push(link.id);
    for (const link of a.relations || [])
      if (resource && link.resource === resource.id) contracts.push(link.contract || link.id);
  }
  return { direct, indirect, contracts };
}

export function statusUse(design, m, status) {
  return relationshipUse(design, m, f => f.arg === m.name && f.options.status?.includes(status));
}

// Edits are autosaved immediately. A broken dependency would leave a design
// that fails validation the next time the browser opens it.
export function checkFieldChange(m, field, next, design) {
  if (!m.fields.includes(field)) return;
  if (field.type === "ref" && (!next || next.type !== "ref" || next.array || next.name !== field.name || next.arg !== field.arg)) {
    const dependency = relationshipUse(design, m, (f, source) =>
      f.options.within === field.name && (source.name === m.name || f.arg === m.name));
    if (dependency)
      throw Error("Change the matching field on " + dependency + " before editing " + field.name + ".");
  }
  const scopedBy = m.fields.find((f) => f.options?.scope && f.options.scope === field.name);
  if (!m.behavior && !scopedBy && !m.fields.some(hasConditions) && !(next && hasConditions(next))) return;
  const fields = next ? m.fields.map((f) => (f === field ? next : f)) : m.fields.filter((f) => f !== field);
  const changed = { ...m, fields };
  for (const candidate of fields) if (hasConditions(candidate)) checkConditions(candidate, changed);
  if (scopedBy && !scopeChoices(changed).some((f) => f.name === field.name))
    throw Error("Change the numbering scope on " + scopedBy.name + " before editing " + field.name + ".");
  try {
    validateBehavior(changed);
  } catch (error) {
    throw Error("Update the dependent module rule first. " + error.message);
  }
}

// Transfer identities only during an explicit edit. A later import with a
// different spelling is never treated as evidence of a rename.
export function revisedFieldMap(d, module, oldName, nextName, fields, baseline=d.architecture, paths) {
  if(!baseline)return;
  const data=structuredClone(baseline);
  const row=data.resources.find(r=>r.service===(module.service||d.name)&&r.name===module.name);
  if(!row)throw Error("Reopen this module from its owning service.");
  if (oldName && paths) {
    // A single editor can rename a parent and several descendants, remove
    // siblings or add replacements. Match only surviving editor objects.
    row.fields = Object.fromEntries(Object.entries(row.fields).flatMap(([key, id]) => {
      if (key !== oldName && !key.startsWith(oldName + ".")) return [[key, id]];
      return paths.has(key) ? [[paths.get(key), id]] : [];
    }));
  } else if(oldName && nextName && oldName!==nextName){
    row.fields=Object.fromEntries(Object.entries(row.fields).map(([k,v])=>[
      k===oldName||k.startsWith(oldName+".")?nextName+k.slice(oldName.length):k,v]));
  }
  const draft={...d,architecture:data,modules:d.modules.map(m=>m===module?{...m,fields}:m)};
  const next=projectModel.architectureFor(draft);
  projectModel.validateArchitecture(next,projectModel.ownersOf(draft),draft.modules);
  return next;
}
// An exact trigger is part of the saved contract even while delivery is paused.
// A trigger covering all status changes can follow any valid graph edit.
export function checkTransitionDelivery(link, module) {
  if (link.trigger !== "changeStatus") return;
  const [from, to] = link.transition || [];
  if (from && !module?.behavior?.transitions?.[from]?.includes(to))
    throw new Error("Delivery " + link.id + " uses " + from + " → " + to +
      ". In Architecture, move this delivery to another transition or remove it first.");
  if (link.enabled && (!module?.statuses?.length ||
      (module.behavior?.actions && !module.behavior.actions.includes("changeStatus"))))
    throw new Error("Delivery " + link.id +
      " needs status changes. Pause it in Architecture before disabling this operation.");
}

// A project runtime or database change also affects services that inherit it.
// Unrelated work in progress stays available only as a reference target.
export function checkModuleGroup(design, members) {
  checkSetupOwners(design);
  const profiles = new Set(design.serviceProfiles?.map((p) => p.name));
  const affected = new Set(members ?? design.modules.filter((m) => !profiles.has(m.service)));
  for (const m of affected) {
    const authority = m.behavior?.release?.delegation;
    if (authority) {
      const register = design.modules.find((v) =>
        (v.service || design.name) === authority.provider && v.name === authority.module);
      if (register) affected.add(register);
    }
  }
  const group={
    ...design,
    modules: design.modules.map((m) => {
      if (affected.has(m)) return m;
      // A moved module must still respect the other modules' route mounts.
      const target = { ...moduleSpec(m.name), service: m.service };
      if (m.singular !== undefined) target.singular = m.singular;
      if (m.generatedId !== undefined) target.generatedId = m.generatedId;
      if (m.plural !== undefined) target.plural = m.plural;
      if (m.behavior?.basePath) target.behavior = { basePath: m.behavior.basePath };
      return target;
    }),
  };
  // The unaffected modules above intentionally have no fields. Validate
  // the full contract against real modules, never against these stubs.
  if(design.architecture){
    if (design.architecture.integrations?.length) {
      const edited = new Map([...affected].map(m => [(m.service || design.name) + "/" + m.name, m]));
      for (const link of design.architecture.integrations) {
        const source = edited.get(link.source + "/" + link.sourceModule);
        if (source) checkTransitionDelivery(link, source);
      }
    }
    const a=projectModel.architectureFor(group);
    group.architecture={...a,relations:[],integrations:[],requirements:[]};
  }
  plan(group);
}

function modelKeys(m) {
  const leaf = m.name.split("/").at(-1).toLowerCase();
  const entity = (m.singular || m.generatedId) && moduleNaming(m).key?.slice(0,-2).toLowerCase();
  return entity && leaf !== entity ? [leaf, entity] : [leaf];
}

// Validate a proposed move without mutating the draft or requiring unrelated
// incomplete fields to be ready for generation.
export function checkPlacement(design, current, next) {
  const moving = (m) => current && m.service===current.service && (m === current || m.name.startsWith(current.name + "/"));
  const owner = (m) => (moving(m) ? next.service : m.service) || design.name;
  const rename = (key) =>
    current && (key === current.name || key.startsWith(current.name + "/"))
      ? next.name + key.slice(current.name.length)
      : key;
  const proposed = design.modules.map((m) => {
    if (!moving(m)) return m;
    return {
      ...m,
      name: rename(m.name),
      singular: current === m ? next.singular : m.singular,
      plural: current === m ? next.plural : m.plural,
      service: next.service,
      fields: m.fields.map((f) =>
        ["ref", "polymorphicRef"].includes(f.type)
          ? { ...f, arg: f.arg.split(",").map(rename).join(",") }
          : f,
      ),
    };
  });
  if (!current) proposed.push(next);
  const future = {
    ...design,
    modules: proposed,
    database: design.runtime === "node" ? design.nodeDatabase : design.database,
  };
  pruneProfiles(future);
  servicePlans(future);
  if (current && current.service === next.service && current.name === next.name) return;
  // A new local model can invalidate an existing external ID, even inside
  // an object. Only inspect the names being introduced into this service.
  if (serviceDesign(future, next).runtime === "node") {
    const added = new Set(proposed.filter((m, i) => m === next || moving(design.modules[i])).flatMap(modelKeys));
    function checkExternal(fields, prefix) {
      for (const f of fields) {
        if (f.type === "objectId" && f.arg && added.has(f.arg.toLowerCase()))
          throw Error(`${prefix}.${f.name} uses ${f.arg} as an external model. Choose another module name.`);
        if (f.type === "object") checkExternal(f.properties || [], prefix + "." + f.name);
      }
    }
    for (const m of design.modules)
      if (!moving(m) && owner(m) === (next.service || design.name)) checkExternal(m.fields, m.name);
  }
  if (!current) return;
  for (const m of design.modules) {
    for (const f of m.fields) {
      if (!["ref", "polymorphicRef"].includes(f.type)) continue;
      for (const name of f.arg.split(",")) {
        const target = design.modules.find((t) => t.name === name && t.service===m.service);
        if (target && (moving(m) || moving(target)) && owner(m) !== owner(target))
          throw Error(
            m.name +
              "." +
              f.name +
              " links to " +
              name +
              ". Remove this relationship before moving the module to another service.",
          );
      }
    }
  }
  // Validate the affected family against its new owner, including generated
  // parent links, reserved field names and adapter-specific module rules.
  checkModuleGroup(
    future,
    proposed.filter((m, i) => moving(design.modules[i])),
  );
  if(design.architecture){
    const a=structuredClone(design.architecture);
    for(const r of a.resources)if(r.service===(current.service||design.name)&&(r.name===current.name||r.name.startsWith(current.name+"/"))){
      r.name=rename(r.name);
      r.service=next.service||design.name;
    }
    const proposal=projectModel.architectureFor({...future,architecture:a});
    projectModel.validateArchitecture(proposal,projectModel.ownersOf(future),future.modules);
    return proposal;
  }
}

// During an edit validate the proposed field and its dependencies, including
// paths back to the source through unfinished modules. This produces no plan.
// Preview, generation and source review always validate every field.
export function checkDraftField(design, module, fields, changed) {
  if (!design.modules.includes(module) || !fields.includes(changed)) throw Error("Choose a field to edit.");
  const source = { ...module, fields };
  const next = { ...design, modules: design.modules.map((m) => (m === module ? source : m)) };
  validateModules(next, { source, changed });
  moduleFields(source);
}

export function delegationRegisters(d, owner) {
  return d.modules.filter((m) => {
    const service = m.service || d.name;
    const policy = m.behavior || {};
    return service !== (owner.service || d.name) && (!policy.recordScope || policy.recordScope === "register") && serviceDesign(d, m).runtime === "go" &&
      /^[a-z][a-zA-Z0-9]{0,62}$/.test(m.name) && (!policy.actions || policy.actions.includes("find")) &&
      m.statuses?.[0] === "active" && m.statuses.includes("revoked") &&
      ["delegate", "resource", "operation", "purpose", "tenant", "validFrom", "validUntil"].every(
        (key) => m.fields.some((f) => f.name === key && f.type === "string" && !f.array && f.required)
      );
  }).map((m) => ({
    provider: m.service || d.name,
    module: m.name,
    collection: m.behavior?.basePath || moduleNaming(m).path,
  }));
}

function validateModules(d, focus) {
  checkIssuerRuntime(d);
  checkServiceProfiles(d);
  checkProject(d);
  const directory = moduleDirectory(d);
  if (d.modules.some(m => m.generatedId)) checkNewEntities(d);
  const paths = new Map();
  const ordered = new Set();
  const visiting = new Set();
  function visit(m) {
    if (ordered.has(m)) return;
    if (visiting.has(m))
      throw Error(`Circular reference at ${m.name}. Add one side later in the generated specs.`);
    visiting.add(m);
    const group = directory.local(m), owner = group.design;
    checkModuleName(d, m, m, directory);
    const authority = m.behavior?.release?.delegation;
    if (authority && d.architecture && !delegationRegisters(d, m).some((r) =>
        r.provider === authority.provider && r.module === authority.module && r.collection === authority.collection)) {
      throw Error("Choose an available delegation register on another Go service for " + m.name + ".");
    }
    const parts = m.name.split("/");
    if (parts.length > 1) {
      const parent = group.modules.get(parentModule(m.name));
      if (owner.runtime === "node" && (parent?.behavior?.recordScope || parent?.behavior?.contextPolicy))
        throw Error("Use a checked reference to " + parent.name + " instead of a nested route under a scoped parent.");
      visit(parent);
    }
    if (m.statuses[0] === "archived")
      throw Error(`${m.name} cannot start archived. Add another status first.`);
    if (
      m.statuses.some((s) => !key.test(s)) ||
      new Set(m.statuses).size !== m.statuses.length ||
      m.statuses.join(",").length > 1024
    ) {
      throw Error(
        `Check ${m.name} statuses for duplicate or invalid names and keep them under 1,024 characters.`,
      );
    }
    const entityKey = m.singular || m.generatedId ? moduleNaming(m).key : parts.at(-1) + "Id";
    const ownerModule = parts.length > 1 && group.modules.get(parentModule(m.name));
    const parentKey = ownerModule && (ownerModule.singular || ownerModule.generatedId)
      ? moduleNaming(ownerModule).key.slice(0,-2) : parts.at(-2);
    function validate(fields, path = "", parents = []) {
      const depth = parents.length;
      const names = new Set();
      const fieldTypes = available(owner, depth);
      for (const [i, f] of fields.entries()) {
        if (focus && !depth && f !== focus.changed) {
          // Preserve edges from other fields for cycle detection. Such a
          // field may still have a blank name or no target of its own.
          if (f.type === "ref" || f.type === "polymorphicRef") {
            for (const key of f.arg.split(",")) {
              const target = group.modules.get(key);
              if (target && target !== m) visit(target);
            }
          }
          continue;
        }
        const where = path + (f.name || (depth ? "Property " : "Field ") + (i + 1));
        const fail = (message, control) => {
          const location = f.name ? m.name + " field " + where : m.name + " · " + where;
          throw Object.assign(Error(location + " · " + message), {
            module: m,
            field: f,
            ancestors: parents,
            control,
          });
        };
        if (!f.name) fail(depth ? "Enter a property name." : "Enter a field name.");
        if (!key.test(f.name)) fail("Start with a letter and use letters, digits or underscores.");
        if (reserved.has(f.name) || (!depth && f.name === entityKey))
          fail("This name is reserved. Choose another.");
        if (!depth && parts.length > 1 && f.name === parentKey)
          fail("The generator adds the parent relationship.");
        if (
          names.has(f.name) ||
          (focus && !depth && fields.some((other) => other !== f && other.name === f.name))
        )
          fail("Duplicate field name. Choose another.");
        names.add(f.name);
        if (!fieldTypes.includes(f.type))
          fail(`${f.type} is unavailable here. Choose a compatible type.`);
        try {
          validateOptions(f, !!depth);
          if (hasConditions(f)) checkConditions(f,m,!!depth);
          if (f.options?.scope && !scopeChoices(m).some((candidate) => candidate.name === f.options.scope))
            throw Error(scopeError);
        } catch (error) {
          fail(error.message, f.type === "sequence" ? "numbering" : "settings");
        }
        if (scalarOnly.includes(f.type) && f.array) fail("Choose a single value.");
        if (f.type === "sequence" && f.numbering !== undefined) {
          try {
            checkNumbering(f.numbering, m.statuses, m.behavior?.initialStatus);
          } catch (error) {
            fail(error.message, "numbering");
          }
        }
        if (managed.includes(f.type) && f.required) fail("Managed files must be optional.");
        if (
          owner.runtime === "go" &&
          (f.type === "encrypted" || f.type === "sequence" || managed.includes(f.type)) &&
          !["postgres", "sqlite", "mysql", "mongodb"].includes(owner.database)
        )
          fail(
            f.type === "sequence"
              ? "Choose PostgreSQL, SQLite, MySQL or MongoDB for sequences."
              : managed.includes(f.type)
                ? "Choose PostgreSQL, SQLite, MySQL or MongoDB for file attachments."
                : "Choose PostgreSQL, SQLite, MySQL or MongoDB for encrypted fields.",
          );
        if (f.type === "object") {
          if (!f.properties?.length) fail("Add a property to this object.");
          validate(f.properties, where + ".", [...parents, f]);
        }
        if (exact.includes(f.type)) {
          const [precision, scale] = f.arg.split(",").map(Number);
          if (!/^\d{1,2},/.test(f.arg) || precision < 1 || precision > 38)
            fail("Precision must be 1–38.", "precision");
          if (!/^\d{1,2},\d{1,2}$/.test(f.arg) || scale >= precision)
            fail("Scale starts at zero and must be less than precision.", "scale");
        }
        if (f.type === "enum") {
          const values = f.arg.split(",");
          if (values.some((v) => !/^[A-Za-z0-9_]+$/.test(v)) || values.length !== new Set(values).size)
            fail("Enter distinct comma-separated values using letters, digits or underscores.");
        }
        if (f.type === "objectId" && f.arg && !identifier.test(f.arg))
          fail("Enter the referenced model name.");
        if (
          f.type === "objectId" &&
          f.arg &&
          owner.runtime === "node" &&
          group.models.has(f.arg.toLowerCase())
        )
          fail("Use ref for a Kimepop module. objectId points to an external model.");
        if (f.type === "ref" || f.type === "polymorphicRef") {
          const names = f.arg.split(",");
          if (f.type === "ref" && names.length !== 1) fail("Choose one related module.");
          if (new Set(names).size !== names.length) fail("Choose distinct related modules.");
          for (const name of names) {
            const target = group.modules.get(name) || directory.first.get(name);
            if (!target) fail("Choose a related module.");
            if ((target.service||d.name)!==(m.service||d.name))
              fail("Use an API contract across service boundaries. References require the same service.");
            if (owner.runtime === "node" && m.behavior?.storage === "relational" &&
                f.type === "ref" && f.options?.check !== false && f.options?.onDelete !== "allow" &&
                target.behavior?.storage !== "relational")
              fail("Choose a relational target for a checked Node.js foreign key. Set its storage under Indexes first.");
            if (f.options?.authorizeLink && !canLinkTarget(target))
              fail("Choose a non-identity module with a find endpoint for each link field.");
            if (owner.runtime === "node" && (target.behavior?.recordScope || target.behavior?.contextPolicy)) {
              try { validateScopedLink(target.behavior, f); }
              catch (error) { fail(error.message, "settings"); }
            }
            if (f.options?.status || f.options?.within) {
              try { checkReferenceRequirements(m, target, f); }
              catch (error) { fail(error.message, "settings"); }
            }
            if (f.options?.hierarchyDepth) {
              if (target !== m) fail("A hierarchy needs a parent in this module.");
              if (m.behavior?.actions && !m.behavior.actions.includes("find"))
                fail("Enable find so the hierarchy can check access to each parent.");
            }
            // Only a different module needs to be generated first.
            if (target !== m) visit(target);
          }
        }
      }
    }
    validate(m.fields);
    validateBehavior(m, owner.runtime + ":" + (owner.runtime === "go" ? owner.database : owner.nodeDatabase));
    if (owner.runtime === "node" && m.behavior?.workflowPolicy?.rules?.length) {
      const used = workflowRelatedFields(m.behavior.workflowPolicy);
      for (const f of m.fields) if (used.has(f.name)) validateRelatedTarget(group.modules.get(f.arg));
    }
    if (m.behavior?.basePath) {
      const service = m.service||d.name;
      const parent = m.name.split("/").slice(0, -1).join("/");
      const route = JSON.stringify([service, parent, m.behavior.basePath]);
      if (paths.has(route))
        throw Error(
          `Another module already uses this path in ${service}. Choose distinct paths for ${paths.get(route)} and ${m.name}.`,
        );
      paths.set(route, m.name);
    }
    visiting.delete(m);
    ordered.add(m);
  }
  if (focus) visit(focus.source);
  else d.modules.forEach(visit);
  return { ordered, directory };
}

function moduleFields(m) {
  const fields = declarations(m.fields);
  if (fields.split(":").length > 257)
    throw Error("Use up to 256 fields including nested properties per module.");
  if (fields.length > 8192) throw Error(`Shorten the field definitions for ${m.name} to 8,192 characters.`);
  const options = {};
  function collect(list, prefix = "") {
    for (const f of list) {
      if (f.options && Object.keys(f.options).length) options[prefix + f.name] = f.options;
      if (f.type === "object") collect(f.properties, prefix + f.name + ".");
    }
  }
  collect(m.fields);
  if (new TextEncoder().encode(JSON.stringify(options)).length > 32768)
    throw Error("Keep field settings under 32 KB per module.");
  return { fields, options };
}

export function plan(d) {
  if (d.modules.some(m => m.lockedViews?.includes("endpoints") && m.behavior?.actions === undefined))
    d = {...d, modules:d.modules.map(protectEndpointLock)};
  const { ordered, directory } = validateModules(d);
  const modules = Array.from(ordered, (m) => {
    const { fields, options } = moduleFields(m);
    const { override } = moduleNaming(m);
    return {
      name: m.name,
      ...(m.singular ? { singular: m.singular } : {}),
      ...(override ? { plural: override } : {}),
      ...(m.service ? { service: m.service } : {}),
      domain: m.domain,
      fields,
      ...(m.behavior && Object.keys(m.behavior).length ? { behavior: m.behavior } : {}),
      ...(Object.keys(options).length ? { options } : {}),
      files: directory.local(m).design.runtime === "go" && !m.behavior?.files && m.fields.some((f) => managed.includes(f.type)),
      statuses: m.statuses.join(","),
    };
  });
  const result = {
    name: d.name,
    ...(d.architecture !== undefined ? { architecture: structuredClone(projectDefinition(d)) } : {}),
    ...(d.iam ? { iam: d.iam } : {}),
    ...(d.iamRuntime ? { iamRuntime: d.iamRuntime } : {}),
    ...(d.iamDatabase ? { iamDatabase: d.iamDatabase } : {}),
    ...(d.serviceProfiles?.length ? { serviceProfiles: structuredClone(d.serviceProfiles) } : {}),
    runtime: d.runtime,
    database: d.runtime === "go" ? d.database : d.nodeDatabase,
    enterprise: d.runtime === "go" && d.enterprise,
    modules,
  };
  servicePlans(result);
  return result;
}

// Partition the already dependency-ordered modules. A service never reads a
// sibling's database. The IAM issuer has a dedicated project and database.
export const firstServicePort = 3100;
// IDs and default grant prefixes follow the entity, independent of the API
// path. Existing projects may have older choices. Only enforce new overrides.
export function checkNewEntities(d, additions) {
  if (!d.modules.some(m => m.singular !== undefined || (additions && m.generatedId))) return;
  const issued = d.iam === "standalone" || d.iam === "embedded" || d.modules.some(m => m.domain === "iam");
  const names = new Map();
  for (const m of d.modules) {
    const { key } = moduleNaming(m);
    if (!key) continue;
    const entity = key.slice(0, -2);
    if (issued && m.singular && /^(users?|roles?|sessions?|auth|iam|admins?)$/i.test(entity))
      throw Error(entity + " is reserved for IAM. Choose a different singular name.");
    const scope = (issued ? "" : (m.service || d.name)) + "/" + entity.toLowerCase();
    const prior = names.get(scope);
    if (prior && (m.singular || prior.singular || (m.generatedId && additions?.has(prior)) ||
      (prior.generatedId && additions?.has(m))))
      throw Object.assign(Error(prior.name + " and " + m.name + " both use " + entity +
        " for record IDs and permissions. Choose a different singular name."), { conflictingEntity:true });
    names.set(scope, m);
  }
}

export function servicePlans(workspace) {
  checkIssuerRuntime(workspace);
  checkServiceProfiles(workspace);
  checkNewEntities(workspace);
  const { iamRuntime, iamDatabase, serviceProfiles = [], architecture, ...d } = workspace;
  const embedded = d.iam === "embedded",
    standalone = d.iam === "standalone";
  if (d.iam !== undefined && !["embedded", "standalone", "none"].includes(d.iam))
    throw Error("Choose how to provide identity.");
  if (d.enterprise && (embedded || standalone))
    throw Error("Enterprise projects require an external identity provider.");
  if (embedded && !Object.hasOwn(nodeDatabases, d.database))
    throw Error(
      "Embedded IAM needs PostgreSQL, SQLite, MySQL or MongoDB. Choose a standalone identity service for this database.",
    );
  const groups = new Map([[d.name, { ...d, iam: embedded ? "embedded" : undefined, modules: [] }]]);
  const names = new Set([d.name.toLowerCase()]);
  const profiles = new Map(serviceProfiles.map((p) => [p.name, p]));
  const paths = new Map();
  for (const m of d.modules) {
    const name = m.service ?? d.name;
    if (typeof name !== "string" || !/^[a-zA-Z][a-zA-Z0-9-]{0,62}$/.test(name))
      throw Error("Use letters, digits and hyphens for service names.");
    if (!groups.has(name)) {
      if (names.has(name.toLowerCase())) throw Error("Service names must be distinct.");
      names.add(name.toLowerCase());
      const profile = profiles.get(name);
      groups.set(name, { ...d, ...profile, name, iam: undefined, modules: [] });
    }
    if (embedded && name === d.name && ["users", "roles", "sessions", "auth"].includes(m.name.toLowerCase()))
      throw Error("IAM already owns " + m.name + ".");
    const { override, path } = moduleNaming(m);
    if ((embedded || standalone) && override && /^(users?|roles?|sessions?|auth|iam|admins?)$/i.test(override))
      throw Error(override + " is reserved for IAM. Choose a different plural name.");
    const route = m.behavior?.basePath || path;
    if (route) {
      const key = JSON.stringify([name, m.name.split("/").slice(0, -1), route]);
      const prior = paths.get(key);
      if (prior && (override || m.singular || prior.override))
        throw Error(
          prior.name + " and " + m.name + " both use /" + route + ". Choose another plural name or API path.",
        );
      paths.set(key, { name: m.name, override: override || m.singular });
    }
    if (
      (standalone || (embedded && name !== d.name)) &&
      /^(users?|roles?|sessions?|auth|iam|admins?)(?:$|\/)/i.test(m.name)
    )
      throw Error(m.name + " is reserved for IAM. Choose a different consumer module name.");
    if (standalone || (embedded && name !== d.name)) consumerReviewGrants(m.behavior?.workflowPolicy);
    groups.get(name).modules.push(m);
  }
  for (const group of groups.values()) {
    const timers = group.modules.filter(m => m.behavior?.schedule?.expireFrom);
    if (!timers.length) continue;
    if (d.enterprise || standalone || embedded && group.name !== d.name)
      throw Error("Scheduled expiry in " + group.name + " requires a dedicated JWT service. Linked issuers cannot issue worker credentials.");
    if (timers.length > 1 || group.modules.some(m => m.behavior?.schedule?.notification))
      throw Error("Use one expiry timer in " + group.name + " without other notification profiles.");
  }
  if (standalone) {
    if (names.has("identity")) throw Error("The standalone identity service reserves the name identity.");
    const runtime = iamRuntime ?? d.runtime;
    groups.set("identity", {
      ...d,
      name: "identity",
      runtime,
      iam: "embedded",
      database: iamDatabase ?? issuerDefault(runtime, d.database),
      modules: [],
    });
  }
  if (groups.size > 65535 - firstServicePort + 1)
    throw Error("There are not enough local ports for these services.");
  return [...groups.values()];
}


// A saved workspace may contain identical module names under different owners.
export function baselineModule(baseline, module) {
  return baseline?.modules.find((candidate) =>
    candidate.name === module.name && (candidate.service || baseline.name) === (module.service || baseline.name));
}

export function fieldSettings(f) {
  const values = {
    name: f.name,
    type: f.type,
    required: !!f.required,
    array: !!f.array,
    index: !!f.options?.index,
    unique: !!f.options?.unique,
  };
  if (f.arg) values.arg = f.arg;
  for (const [key, v] of Object.entries(f.options || {})) values[key] = v;
  if (f.fields) values.fields = f.fields;
  return values;
}

export function pendingField(saved, proposed) {
  if (!saved) return true;
  const a = fieldSettings(saved), b = fieldSettings(proposed);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .some((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
}
