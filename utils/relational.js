// Pure declarations. Keep field defaults, examples, private names and user data
// out of native source and the migration journal.
const types = new Set([
  "string",
  "text",
  "enum",
  "integer",
  "number",
  "boolean",
  "dateOnly",
  "timestamp",
  "uuid",
  "ref",
  "currency",
  "country",
  "ulid",
  "decimal",
  "percentage",
]);
const projected = (f) =>
  !f.internal && !f.inputOnly && !f.classification && !f.readPermission && !f.visibleWhen;
const checked = (f) => f.type === "ref" && f.check && f.onDelete !== "allow";
const table = (collection) => "kp_native_" + collection.toLowerCase();

function validate(raw, naming, fields, SpecError) {
  const fail = () => {
    throw new SpecError("Use 1–40 supported scalar fields and simple public indexes for relational storage.");
  };
  if (
    raw.storage !== "relational" ||
    raw.domain === "iam" ||
    !fields.some(projected) ||
    fields.length > 40 ||
    !/^[a-zA-Z][a-zA-Z0-9]{0,44}$/.test(naming.camelSingular)
  )
    fail();
  const names = new Set([naming.idField.toLowerCase()]);
  for (const f of fields) {
    if (
      !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(f.name) ||
      /^(?:kp_|id$|module$|version$)/i.test(f.name) ||
      names.has(f.name.toLowerCase()) ||
      f.array ||
      f.computed ||
      f.copy ||
      f.copyOf ||
      (projected(f) && !types.has(f.type)) ||
      (!projected(f) && checked(f)) ||
      (f.type === "enum" &&
        (!Array.isArray(f.values) ||
          !f.values.length ||
          f.values.some((v) => typeof v !== "string" || v.includes("\0"))))
    )
      fail();
    names.add(f.name.toLowerCase());
  }
  const allowed = new Set(fields.filter(projected).map((f) => f.name));
  const indexes = raw.indexes ?? [];
  if (!Array.isArray(indexes) || indexes.length > 32) fail();
  for (const index of indexes) {
    const keys = Object.entries(index?.fields || {});
    if (
      !keys.length ||
      keys.length > 8 ||
      keys.some(([name, dir]) => !allowed.has(name) || ![1, -1].includes(dir)) ||
      Object.keys(index.options || {}).some((k) => !["unique", "name"].includes(k)) ||
      (index.options?.unique !== undefined && typeof index.options.unique !== "boolean")
    )
      fail();
  }
}

function layout(spec) {
  const { idField, camelSingular: collection } = spec.naming;
  const columns = [{ name: idField, type: "string", required: true, unique: true }];
  for (const f of spec.persistedFields.filter(projected)) {
    const column = { name: f.name, type: f.type, required: f.required, unique: f.unique };
    if (f.type === "enum") column.values = f.values;
    if (checked(f)) {
      const target = spec.refTargets?.[f.target];
      if (!target?.storage) throw Error("A checked relational reference requires a relational target.");
      column.foreign = { table: table(target.naming.camelSingular), key: target.naming.idField };
    }
    if (!f.unique && (f.index || f.type === "ref" || f.searchable || spec.display?.includes(f.name)))
      column.index = true;
    columns.push(column);
  }
  const indexes = spec.extraIndexes.map((i) => ({ fields: i.fields, unique: i.options?.unique === true }));
  return { collection, table: table(collection), columns, indexes };
}
const publicColumns = (spec) => spec.fields.filter((f) => projected(f) && f.inList).map((f) => f.name);

function validateRelations(raw, fields, SpecError) {
  const name = (key) =>
    typeof key === "string" &&
    /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(key) &&
    !(key in Object.prototype) &&
    key !== "prototype";
  const plain = (o) => o && typeof o === "object" && Object.getPrototypeOf(o) === Object.prototype;
  const valid = (rel) =>
    plain(rel) &&
    name(rel.module) &&
    /^[a-zA-Z][a-zA-Z0-9]{0,44}$/.test(rel.module) &&
    name(rel.via) &&
    Object.keys(rel).every((k) => ["module", "via", "forward", "fields", "limit"].includes(k)) &&
    (rel.forward === undefined || typeof rel.forward === "boolean") &&
    (rel.limit === undefined ||
      (Number.isInteger(rel.limit) && rel.limit >= 1 && rel.limit <= (rel.forward ? 1 : 100))) &&
    Array.isArray(rel.fields) &&
    rel.fields.length >= 1 &&
    rel.fields.length <= 40 &&
    rel.fields.every(name) &&
    new Set(rel.fields).size === rel.fields.length;
  if (
    !raw.storage ||
    !plain(raw.relations) ||
    !Object.keys(raw.relations).length ||
    Object.keys(raw.relations).length > 16 ||
    fields.some((f) => ["expand", "relations"].includes(f.name)) ||
    Object.entries(raw.relations).some(([key, rel]) => !name(key) || !valid(rel))
  )
    throw new SpecError(
      "Use 1–16 named relational links with a module, via, distinct public fields and a valid limit.",
    );
}

function resolveRelations(source, modulePath, load, SpecError) {
  for (const rel of Object.values(source.relations)) {
    const target = rel.module === modulePath ? source : load(rel.module);
    const owner = rel.forward ? source : target;
    const link = owner.fields.find((f) => f.name === rel.via);
    if (
      modulePath.includes("/") ||
      !target.storage ||
      !target.permissions.read ||
      !["list", "find"].every((action) => target.actions.includes(action)) ||
      !link ||
      !checked(link) ||
      link.to !== (rel.forward ? rel.module : modulePath) ||
      !publicColumns(owner).includes(rel.via) ||
      rel.fields.some((key) => !publicColumns(target).includes(key))
    )
      throw new SpecError(
        "Relations require a checked public reference and public list fields on a readable relational module.",
      );
  }
}
module.exports = { validate, layout, validateRelations, resolveRelations, publicColumns };
