const fs = require("node:fs");
const path = require("node:path");
const { UserError } = require("./project");

const catalogueBytes = 1 << 20;
const inherited = new Set(Object.getOwnPropertyNames(Object.prototype).map((name) => name.toLowerCase()));
const allowed = (p) =>
  typeof p === "string" &&
  /^([A-Za-z][A-Za-z0-9_]{0,62}):[A-Za-z][A-Za-z0-9_]{0,62}$/.test(p) &&
  !/^(users?|roles?|sessions?|auth|iam|admins?|constructor|prototype):/i.test(p) &&
  !inherited.has(p.split(":")[0].toLowerCase());

// Imported grants may add names to the registry, never to any principal.
module.exports = function consumerPermissions(root) {
  const file = path.join(root, ".kimepop", "consumer-permissions.json");
  if (!fs.existsSync(file)) return [];
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.size > catalogueBytes || fs.lstatSync(path.dirname(file)).isSymbolicLink())
      throw Error();
    const data = fs.readFileSync(file);
    if (data.length > catalogueBytes) throw Error();
    const grants = JSON.parse(data.toString("utf8"));
    if (!Array.isArray(grants) || !grants.every(allowed)) throw Error();
    return [...new Set(grants)].sort();
  } catch {
    throw new UserError(
      "Use a JSON array of explicit resource:action grants for consumer permissions. Exclude IAM and wildcards.",
    );
  }
};
module.exports.allowed = allowed;
