// Only the isolated backup rehearsal can select an explicit earlier build.
// The development Node CLI can share a package version and even bin/cli.js
// with a different generator. Compare its inputs rather than the version.
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function signature(runtime, file) {
  if (!path.isAbsolute(file)) throw Error();
  const hash = createHash("sha256");
  const block = Buffer.alloc(64 * 1024);
  function visit(source, label) {
    const info = fs.lstatSync(source);
    if (info.isDirectory() && runtime === "node") {
      for (const name of fs.readdirSync(source).sort())
        if (name !== ".DS_Store") visit(path.join(source, name), label + "/" + name);
      return;
    }
    if (!info.isFile()) throw Error();
    hash.update(JSON.stringify([label, info.size]));
    const fd = fs.openSync(source, "r");
    try {
      for (;;) {
        const length = fs.readSync(fd, block);
        if (!length) break;
        hash.update(block.subarray(0, length));
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  if (runtime === "go") {
    fs.accessSync(file, fs.constants.X_OK);
    visit(file, "kimepop-go");
  } else {
    const root = path.dirname(path.dirname(file));
    if (file !== path.join(root, "bin", "cli.js")) throw Error();
    if (JSON.parse(fs.readFileSync(path.join(root, "package.json"))).name !== "kimepop") throw Error();
    for (const rel of ["bin/cli.js", "package.json", "commands", "templates", "generators", "utils"])
      visit(path.join(root, rel), rel);
  }
  return hash.digest("hex");
}

module.exports = function priorCompiler(runtime, current, env, isolated) {
  if (env.KP_BACKUP_PROFILES !== "history") return current;
  if (!isolated) throw Error("Use the isolated backup fixture.");
  const previous = runtime === "go" ? env.KP_PRIOR_GO_CLI : env.KP_PRIOR_NODE_CLI;
  try {
    if (signature(runtime, previous) === signature(runtime, current.at(-1))) throw Error();
  } catch {
    throw Error("Choose a distinct local " + runtime + " compiler for the earlier project.");
  }
  return [...current.slice(0, -1), previous];
};
