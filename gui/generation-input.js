const moduleName = /^[A-Za-z][A-Za-z0-9]{0,62}(?:\/[A-Za-z][A-Za-z0-9]{0,62})*$/;
const identifier = /^[A-Za-z][A-Za-z0-9]{0,62}$/;
// Both CLIs parse the recursive grammar. Bound work and reject any other alphabet here.
const fields = /^[A-Za-z][A-Za-z0-9_\/:,()!\[\]]+$/;
const statuses = /^[A-Za-z][A-Za-z0-9_]*(?:,[A-Za-z][A-Za-z0-9_]*){0,31}$/;

module.exports = async function valid(d) {
  if (
    !d ||
    typeof d.name !== "string" ||
    !/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(d.name) ||
    typeof d.enterprise !== "boolean" ||
    !Array.isArray(d.modules)
  )
    return false;
  if (d.runtime === "node") {
    if (!["mongodb", "postgres", "mysql", "sqlite"].includes(d.database) || d.enterprise) return false;
  } else if (
    d.runtime !== "go" ||
    !["postgres", "sqlite", ...(!d.enterprise ? ["oracle", "sqlserver", "mongodb", "mysql"] : [])].includes(
      d.database,
    )
  )
    return false;

  const { moduleNaming, parentModule, generatedDirectory, checkNewEntities } = await import("./web/design.mjs");
  const seen = new Set(), owned = new Set();
  for (const m of d.modules) {
    if (
      !m ||
      Object.hasOwn(m, "generatedId") ||
      !["name", "domain", "fields", "statuses"].every((k) => typeof m[k] === "string") ||
      m.name.length > 127 || !moduleName.test(m.name) ||
      seen.has((d.architecture ? String(m.service||d.name).toLowerCase()+'/' : '') + m.name.toLowerCase()) ||
      (m.domain && !identifier.test(m.domain)) ||
      (m.files &&
        (m.files !== true ||
          ((Array.isArray(d.serviceProfiles) &&
            d.serviceProfiles.find((s) => s?.name === m.service)?.runtime) ||
            d.runtime) !== "go")) ||
      m.fields.split(":").length > 257 ||
      m.fields.length > 8192 ||
      (m.fields && !fields.test(m.fields)) ||
      (m.options !== undefined &&
        (!m.options ||
          typeof m.options !== "object" ||
          Array.isArray(m.options) ||
          Buffer.byteLength(JSON.stringify(m.options)) > 32768)) ||
      (m.behavior !== undefined &&
        (!m.behavior || typeof m.behavior !== "object" || Array.isArray(m.behavior) ||
          Buffer.byteLength(JSON.stringify(m.behavior)) > 32768)) ||
      m.statuses.length > 1024 ||
      (m.statuses && !statuses.test(m.statuses))
    )
      return false;
    try {
      moduleNaming(m);
    } catch {
      return false;
    }
    const owner = m.service || d.name;
    const parent = parentModule(m.name);
    if (parent && (!owned.has(owner + "/" + parent) || generatedDirectory.test(m.name.split("/").at(-1))))
      return false;
    owned.add(owner + "/" + m.name);
    seen.add((d.architecture ? String(m.service||d.name).toLowerCase()+'/' : '') + m.name.toLowerCase());
  }
  try {
    checkNewEntities(d);
  } catch {
    return false;
  }
  return true;
};
