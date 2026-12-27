// A test records a reviewed ID only after it has checked the resulting file,
// restored value or lack of an unintended write. No browser or form content.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const root = path.resolve(__dirname, "../..");
const proofs = new Set();

function engine(base) {
  const digest = createHash("sha256");
  for (const name of [
    "control-indirect",
    "control-receipt",
    "control-coverage",
    "control-policies",
    "control-sites",
    "observe-controls",
  ]) {
    const file = path.join(base, "scripts/acceptance", name + ".cjs");
    if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile())
      throw Error("Invalid indirect evidence source.");
    digest.update(name).update("\0").update(fs.readFileSync(file)).update("\0");
  }
  return digest.digest("hex");
}

function confirm(name) {
  if (!/^[a-z][a-z0-9-]{0,45}$/.test(name)) throw Error("Invalid indirect assertion ID.");
  // Keep only IDs in memory. Hermetic fixtures may strip the environment
  // while a test runs. The opt-in observer alone writes this set on exit.
  proofs.add(name);
}

function save(directory, file, result) {
  if (result.workerExit || result.errors.length || !proofs.size) return;
  const folder = path.join(directory, "indirect");
  fs.mkdirSync(folder, { mode: 0o700, recursive: true });
  const stats = fs.lstatSync(folder);
  if (!stats.isDirectory() || stats.mode & 0o077 || (process.getuid && stats.uid !== process.getuid()))
    throw Error("Choose a private directory for indirect evidence.");
  const receipt = {
    version: 1,
    worker: sha(JSON.stringify(result)),
    engine: engine(root),
    proofs: [...proofs].sort(),
  };
  fs.writeFileSync(path.join(folder, file), JSON.stringify(receipt) + "\n", { mode: 0o600, flag: "wx" });
}

module.exports = { confirm, save, engine };
