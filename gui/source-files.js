// Paths come from a reviewed source snapshot or from the local generator.
// Never accept a file list or path from an HTTP request.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { UserError } = require("../utils/project");

function directory(parent, name, made) {
  const dir = path.join(parent, name);
  const info = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (info === undefined) {
    fs.mkdirSync(dir, { mode: 0o700 });
    made?.push(dir);
  } else if (!info.isDirectory()) throw new UserError("Check the source and backup directories for links.");
  return dir;
}

function filePath(root, rel, made) {
  const parts = rel.split("/");
  if (
    parts.some(
      (part) => !part || part === "." || part === ".." || part.includes("\\") || path.isAbsolute(part),
    )
  )
    throw new UserError("Invalid source path.");
  const last = parts.pop();
  let dir = root;
  for (const part of parts) dir = directory(dir, part, made);
  return path.join(dir, last);
}

function write(file, entry, durable = false) {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, entry.data);
    if (process.platform !== "win32") fs.fchmodSync(fd, entry.mode);
    if (durable) fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function put(root, rel, entry, durable = false) {
  write(filePath(root, rel), entry, durable);
}
function sameFile(file, entry) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  return (
    info?.isFile() &&
    (process.platform === "win32" || (info.mode & 0o777) === entry.mode) &&
    info.size === entry.data.length &&
    fs.readFileSync(file).equals(entry.data)
  );
}

// Publish prepared bytes exclusively. Hard links keep an interrupted write
// out of the source tree. Some removable volumes only support exclusive copy.
function publish(source, file, entry) {
  try {
    fs.linkSync(source, file);
  } catch (error) {
    if (!["EXDEV", "ENOSYS", "EOPNOTSUPP", "ENOTSUP", "EPERM"].includes(error.code)) throw error;
    fs.copyFileSync(source, file, fs.constants.COPYFILE_EXCL);
    if (process.platform !== "win32") fs.chmodSync(file, entry.mode);
  }
}

// Both a single project and a service workspace have one reviewed batch.
// Back up every replaced file before the first write. On rollback remove
// only files and directories actually created by this attempt.
function commit(root, id, changes, reserve, onPrepared) {
  const backup = ".kimepop/.gui-backups/" + id;
  const base = directory(directory(root, ".kimepop"), ".gui-backups");
  const dest = path.join(root, backup);
  if (!fs.lstatSync(path.join(base, ".gitignore"), { throwIfNoEntry: false }))
    fs.writeFileSync(path.join(base, ".gitignore"), "*\n", { flag: "wx", mode: 0o600 });
  fs.mkdirSync(dest, { mode: 0o700 });
  for (const change of changes) if (change.old) put(dest, change.rel, change.old, true);
  fs.writeFileSync(
    path.join(dest, "added.json"),
    JSON.stringify(changes.filter((c) => !c.old).map((c) => c.rel)),
    { flag: "wx", mode: 0o600, flush: true },
  );
  const done = [],
    made = [];
  const staged = path.join(dest, ".pending-" + randomUUID());
  fs.mkdirSync(staged, { mode: 0o700 });
  try {
    // Fail on a short write or lack of disk space before touching any
    // original. The backup and the prepared copy are independent files.
    for (const [index, c] of changes.entries()) {
      if (c.next) write(path.join(staged, String(index)), c.next, true);
    }
    // A host may retain read-only evidence before any source is published.
    // Failure here leaves all originals in place.
    let confirm;
    try {
      confirm = onPrepared?.(changes);
    } catch {
      throw Object.assign(new UserError("Check the private console folder. The host could not record this source save."), { beforeWrite: true });
    }
    if (reserve) {
      const target = filePath(root, reserve, made);
      fs.mkdirSync(target, { mode: 0o700 });
      made.push(target);
    }
    for (const [index, c] of changes.entries()) {
      const file = filePath(root, c.rel, made);
      if (c.old) {
        if (!sameFile(file, c.old)) throw Error("Concurrent edit");
        fs.unlinkSync(file);
      }
      const step = { file, change: c, written: false };
      done.push(step);
      if (c.next) {
        publish(path.join(staged, String(index)), file, c.next);
        step.written = true;
      }
    }
    confirm?.();
  } catch (error) {
    if (error instanceof UserError && error.beforeWrite) throw error;
    for (const { file, change: c, written } of done.reverse()) {
      try {
        if (written && sameFile(file, c.next)) fs.unlinkSync(file);
        if (c.old && !fs.lstatSync(file, { throwIfNoEntry: false })) write(file, c.old, true);
      } catch {
        // A concurrent local edit must survive. Reconcile against the
        // original revision and retain the backup even if rollback fails.
      }
    }
    for (const dir of made.reverse()) {
      try {
        fs.rmdirSync(dir);
      } catch {
        /* Only remove empty directories. */
      }
    }
    throw new UserError(
      "Could not apply all files. Check the project and its .kimepop backup before continuing.",
    );
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
  return backup;
}
module.exports = { commit, put, sameFile };
