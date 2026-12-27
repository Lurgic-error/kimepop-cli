// Desktop recovery writes a new tree only. The desktop picker owns the path.
// The browser and the private receipt hold no absolute paths or file bodies.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { UserError } = require("../utils/project");
const publish = require("./source-copy");
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const mismatch = () =>
  new UserError("Check the latest save, original source and verified backup before recovery.");
const privateItem = (stat) =>
  process.platform === "win32" || (!(stat.mode & 0o077) && stat.uid === process.getuid());
const exists = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const sameReview = (a, b) => a.proof === b.proof && a.files === b.entries.size && a.reviewed === b.reviewed;
const result = (record) => {
  if (!record) return { state: "available" };
  const { state, attempt, reviewed, files } = record;
  return { state, attempt, files, reviewed };
};

// Exclusive reservation per save and project. If publication or the final
// receipt is interrupted, the only permitted action is a read-only comparison.
function readRecord(dir, id) {
  const stat = exists(dir);
  if (!stat) return;
  if (!stat.isDirectory() || !privateItem(stat) || fs.realpathSync(dir) !== dir) throw mismatch();
  const done = path.join(dir, "copied");
  const pending = path.join(dir, "pending");
  const verified = !!exists(done);
  if (verified && exists(pending)) throw mismatch();
  const fd = fs.openSync(
    verified ? done : pending,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0),
  );
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || !privateItem(info) || info.nlink !== 1 || info.size > 1024) throw mismatch();
    const { id: owner, attempt, files, reviewed, proof } = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (
      owner !== id ||
      typeof attempt !== "string" ||
      !uuid.test(attempt) ||
      !Number.isSafeInteger(files) ||
      files < 1 ||
      !Number.isSafeInteger(reviewed) ||
      reviewed < 1 ||
      typeof proof !== "string" ||
      !/^[a-f0-9]{64}$/.test(proof)
    )
      throw mismatch();
    return { id, attempt, files, reviewed, proof, state: verified ? "copied" : "unknown" };
  } finally {
    fs.closeSync(fd);
  }
}
module.exports = function sourceRecovery({ root, location, chooseParent, plan, guard }) {
  let current;
  function record(id) {
    const stored = readRecord(location(id), id);
    return stored || (current?.id === id ? current : undefined);
  }
  function status(id) {
    try {
      return result(record(id));
    } catch {
      return { state: "unavailable" };
    }
  }
  function reviewed(entry) {
    guard();
    const rebuilt = plan(entry.id);
    if (!sameReview(entry, rebuilt)) throw mismatch();
    return rebuilt.entries;
  }
  async function handle(input, signal) {
    const { action, id, attempt } = input;
    if (
      typeof id !== "string" ||
      !uuid.test(id) ||
      !["review", "cancel", "publish", "verify"].includes(action) ||
      (action === "review"
        ? Object.keys(input).length !== 2
        : Object.keys(input).length !== 3 || typeof attempt !== "string" || !uuid.test(attempt))
    )
      throw mismatch();
    const entry = record(id);
    if (action === "review") {
      if (entry && ["copied", "choosing", "unknown"].includes(entry.state)) return result(entry);
      const { entries, proof, reviewed } = plan(id);
      if (!entries.size || !reviewed) throw mismatch();
      current = { id, attempt: randomUUID(), state: "ready", proof, files: entries.size, reviewed };
      return result(current);
    }
    if (!entry || entry.attempt !== attempt || ["cancelled", "rejected"].includes(entry.state))
      throw mismatch();
    if (entry.state === "copied" || entry.state === "choosing") return result(entry);
    if (action === "verify") {
      if (entry.state !== "unknown") throw mismatch();
      reviewed(entry);
      const parent = await chooseParent();
      if (!parent || signal.aborted) return { ...result(entry), verification: "cancelled" };
      const dir = location(id);
      if (!publish.checkPublished(parent, attempt, reviewed(entry)))
        return { ...result(entry), verification: "mismatch" };
      const pending = readRecord(dir, id);
      if (pending?.attempt !== attempt || pending.proof !== entry.proof) throw mismatch();
      if (pending.state === "copied") return result(pending);
      fs.renameSync(path.join(dir, "pending"), path.join(dir, "copied"));
      entry.state = "copied";
      return result(entry);
    }
    if (entry.state === "unknown") return result(entry);
    if (action === "cancel") {
      entry.state = "cancelled";
      return result(entry);
    }
    // Recheck the same review on both sides of the asynchronous native prompt.
    entry.state = "choosing";
    let reserved = false,
      dir;
    try {
      reviewed(entry);
      const parent = await chooseParent();
      if (!parent || signal.aborted) {
        entry.state = "cancelled";
        return result(entry);
      }
      const files = reviewed(entry);
      dir = location(id);
      fs.mkdirSync(dir, { mode: 0o700 });
      reserved = true;
      fs.writeFileSync(
        path.join(dir, "pending"),
        JSON.stringify({ id, attempt, files: entry.files, reviewed: entry.reviewed, proof: entry.proof }),
        { flag: "wx", mode: 0o600, flush: true },
      );
      publish({
        root,
        destination: parent,
        id: attempt,
        files,
        changes: [],
        check() {
          reviewed(entry);
          const receipt = readRecord(location(id), id);
          if (receipt?.attempt !== attempt || receipt.state !== "unknown") throw mismatch();
        },
      });
      fs.renameSync(path.join(dir, "pending"), path.join(dir, "copied"));
      entry.state = "copied";
    } catch (error) {
      entry.state = reserved ? "unknown" : "rejected";
      if (reserved && error.beforeWrite) {
        const pending = readRecord(location(id), id);
        if (pending?.attempt === attempt && pending.state === "unknown") {
          fs.unlinkSync(path.join(dir, "pending"));
          fs.rmdirSync(dir);
          entry.state = "rejected";
        }
      }
    }
    return result(entry);
  }
  return { handle, status };
};
