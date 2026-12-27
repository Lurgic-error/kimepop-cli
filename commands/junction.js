const { junctionTarget, loadModuleSpec, UserError } = require("../utils/project");

// Names on the flag are service-local module keys. Field names follow the
// resolved singulars, including an authored --singular declaration.
module.exports = function addJunction(project, raw, input) {
  const keys = typeof input === "string" ? input.split(",").map((key) => key.trim()) : [];
  if (
    keys.length !== 2 ||
    keys[0] === keys[1] ||
    keys.some((key) => !/^[A-Za-z][A-Za-z0-9]*(\/[A-Za-z][A-Za-z0-9]*)*$/.test(key))
  )
    throw new UserError("Specify --junction once with two distinct local module names, e.g. member,group.");
  const fields = {};
  for (const key of keys) {
    const dir = junctionTarget(project, key);
    const target = loadModuleSpec(project, dir, { resolveRefs: false, resolveUses: false });
    const name = target.naming.camelSingular;
    if (name in raw.fields)
      throw new UserError("Junction field " + name + " conflicts with an existing field or target singular.");
    raw.fields[name] = {
      type: "ref",
      to: key,
      required: true,
      updatable: false,
      authorizeLink: true,
      onArchive: "restrict",
      onDelete: "restrict",
    };
    fields[name] = 1;
  }
  return { fields, options: { unique: true } };
};
