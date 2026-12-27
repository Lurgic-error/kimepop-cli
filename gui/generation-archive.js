// A generated service is cached as compressed, verified source entries.
// No browser data is interpreted as a path; never cache trusted project edits.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setImmediate } = require("node:timers/promises");
const { getHeapStatistics } = require("node:v8");
const { deflateRawSync } = require("node:zlib");
const { Zip, ZipPassThrough } = require("fflate");
const { UserError } = require("../utils/project");
const sourceBudget = require("./source-budget");

const MiB = 1024 * 1024;
function memory() {
  return Math.min(getHeapStatistics().heap_size_limit, process.constrainedMemory?.() || os.totalmem());
}

// Keep the existing per-owner and per-file protections. Only compressed
// entries survive between owners. Reserve room for the final ZIP, metadata
// and active generator processes separately from the working directory.
async function limits(tmp, plans) {
  const { bsize, bavail } = await fs.statfs(tmp);
  const scratch = bsize * bavail;
  const max = Math.min(memory() / 3, scratch / 4);
  let remaining = max;
  const cost = plans.reduce((n, p) => n + MiB + p.modules.length * 32768, 0);
  const fail = () => {
    throw new UserError("The generated source needs more memory or temporary space. Free space and try again.");
  };
  if (cost > max) fail();
  return {
    workers: Math.max(1, Math.min(3, Math.floor(os.availableParallelism() / 2), Math.floor(max / (256 * MiB)))),
    charge(size) {
      if (!Number.isSafeInteger(size) || size < 0 || (remaining -= size) < 0) fail();
    },
  };
}

function cache() {
  const records = new Map();
  let remaining = Math.min(192 * MiB, memory() / 12);
  return {
    get(key) {
      const record = records.get(key);
      if (record) {
        records.delete(key);
        records.set(key, record);
      }
      return record;
    },
    set(key, record) {
      if (records.has(key)) return;
      const weight = record.entries.reduce((n, e) => n + e.body.length + Buffer.byteLength(e.name) + 384, 0);
      if (weight > Math.min(192 * MiB, memory() / 12)) return;
      while (remaining < weight && records.size) {
        const stale = records.keys().next().value;
        remaining += records.get(stale).weight;
        records.delete(stale);
      }
      records.set(key, { ...record, weight });
      remaining -= weight;
    },
  };
}

// A listener can outlive a local template change or CLI upgrade. Compare
// package inputs on every generation, including added and deleted templates.
// If an input cannot be identified safely, bypass reuse for this runtime.
async function generationVersion(runtime, signal) {
  const hash = createHash("sha256");
  async function visit(file, label) {
    signal.throwIfAborted();
    const stat = await fs.lstat(file, { bigint: true });
    if (stat.isDirectory()) {
      for (const child of (await fs.readdir(file)).sort()) await visit(path.join(file, child), label + "/" + child);
    } else if (!stat.isFile()) throw Error("Unknown input");
    else hash.update(JSON.stringify([label, ...[stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].map(String)]));
  }
  try {
    if (runtime === "go") {
      const bin = process.env.KIMEPOP_GO || "kimepop-go";
      const paths = path.isAbsolute(bin) ? [bin] : (process.env.PATH || "").split(path.delimiter)
        .filter(path.isAbsolute).map((parent) => path.join(parent, bin));
      let selected;
      for (const file of paths) {
        try { selected = await fs.realpath(file); break; } catch { /* Try the next PATH entry. */ }
      }
      if (!selected) return null;
      await visit(selected, selected);
    } else {
      hash.update(process.version);
      for (const name of ["package.json", "bin/cli.js", "commands", "generators", "utils", "templates", "gui/web/field-options.mjs", "gui/web/domain.mjs", "gui/web/design.mjs", "gui/generation-input.js"])
        await visit(path.join(__dirname, "..", name), name);
    }
    return hash.digest("hex");
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

function entry(name, data) {
  // Use fflate's ZIP CRC and Node's native compression. A copy detaches
  // small entries from zlib's much larger scratch buffers.
  const file = new ZipPassThrough(name);
  file.ondata = () => {};
  file.push(data, true);
  return { name, crc: file.crc, size: data.length, body: Buffer.from(deflateRawSync(data, { level: 3 })) };
}

function relative(name) {
  if (!name || path.posix.isAbsolute(name) || name.includes("\\") || name.includes(":") ||
      name.split("/").some((x) => !x || x === "." || x === ".." || x.includes("\0")))
    throw new UserError("Only relative project paths are allowed.");
}

async function collect(dir, signal, budget, prefix) {
  const charge = sourceBudget(), entries = [];
  let size = 0;
  async function walk(folder, parent) {
    const listing = await fs.readdir(folder, { withFileTypes: true });
    listing.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const item of listing) {
      signal.throwIfAborted();
      const file = path.join(folder, item.name);
      const name = parent + item.name;
      relative(name);
      if (item.isDirectory()) await walk(file, name + "/");
      else {
        if (!item.isFile()) throw new UserError("Only regular project files can be archived.");
        const info = await fs.lstat(file);
        if (!info.isFile()) throw new UserError("Unexpected generated link.");
        charge(info.size, prefix + name);
        const cost = info.size + 1024 + Buffer.byteLength(prefix + name);
        budget.charge(cost);
        size += cost;
        const bytes = await fs.readFile(file, { signal });
        if (bytes.length !== info.size) throw new UserError("Source changed during generation.");
        entries.push(entry(name, bytes));
      }
    }
  }
  await walk(dir, "");
  return { entries, size };
}

async function assemble(owners, overlay, signal, budget) {
  const chunks = [], seen = new Set();
  const out = new Zip((error, data) => {
    if (error) throw error;
    chunks.push(data);
  });
  // ZIP timestamps are local DOS time. Fix the components rather than using
  // wall time or interpreting UTC in the operator's local time zone.
  const mtime = new Date(2000, 0, 1);
  function append(prefix, { name, size, crc, body }) {
    const filename = prefix + name;
    relative(filename);
    const key = filename.toLowerCase();
    if (seen.has(key)) throw new UserError("Two generated files have the same output path.");
    seen.add(key);
    const compressed = { filename, size, crc, compression: 8, mtime };
    out.add(compressed);
    compressed.ondata(null, body, true);
  }
  for (const { prefix, entries } of owners) {
    for (const file of entries) {
      if (seen.size % 256 === 0) await setImmediate();
      signal.throwIfAborted();
      append(prefix, file);
    }
  }
  const charge = sourceBudget();
  for (const name of Object.keys(overlay).sort()) {
    signal.throwIfAborted();
    const data = overlay[name];
    charge(data.length, name);
    budget.charge(data.length + Buffer.byteLength(name) + 1024);
    append("", entry(name, data));
  }
  out.end();
  signal.throwIfAborted();
  return Buffer.concat(chunks);
}

module.exports = { limits, cache, generationVersion, collect, assemble, entry };

