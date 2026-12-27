// Provision a service outside of the project and private console settings.
// The profile must never be served to the page, even when it is malformed.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

module.exports = function provision(root, design, folder, environment) {
  if (!fs.existsSync(folder)) fs.mkdirSync(folder, { mode: 0o700 });
  const real = fs.realpathSync(root);
  const file = path.join(folder, createHash("sha256").update(real).digest("hex") + ".json");
  const profile = {
    root: real,
    name: design.name,
    runtime: design.runtime,
    database: design.runtime === "go" ? design.database : design.nodeDatabase,
    environment,
  };
  const save = (value = profile) => {
    fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  };
  save();
  return { file, save, profile };
};
