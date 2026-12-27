// Append-only application receipts. Each new head commits the verified log
// prefix. Independently keep checkpoints to detect replacement of both files.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const { writeJSON, readJSON } = require("./settings");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const fail = () => {
  throw new UserError(
    "Activity journal verification failed. Preserve the private directory and inspect the saved receipts.",
  );
};
const invalid = () => {
  throw new UserError(
    "The checkpoint does not match this project's receipt history. Check the project and the original checkpoint.",
  );
};
module.exports = function journal(directory, root) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, "console-activity.ndjson"),
    head = path.join(directory, "activity-head.json");
  const scope = digest(root).slice(0, 24);
  function entries() {
    let saved,
      raw = "";
    try {
      saved = readJSON(head, undefined);
      if (
        saved !== undefined &&
        (!saved || saved.scope !== scope || !Number.isSafeInteger(saved.count) || saved.count < 1)
      )
        fail();
      if (fs.existsSync(file)) {
        const info = fs.lstatSync(file);
        if (!info.isFile() || info.nlink !== 1 || info.size > 16 << 20) fail();
        raw = fs.readFileSync(file, "utf8");
      }
    } catch {
      fail();
    }
    if (raw && !raw.endsWith("\n")) fail();
    const list = [];
    let previous = "";
    for (const line of raw.slice(0, -1).split("\n")) {
      if (!raw) break;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        fail();
      }
      if (!event || typeof event !== "object" || Array.isArray(event)) fail();
      const { checksum, ...content } = event;
      if (checksum !== digest(JSON.stringify(content)) || event.previous !== previous) fail();
      previous = digest(line);
      list.push(event);
      if (saved?.count === list.length && previous !== saved.hash) fail();
    }
    if (saved?.count > list.length) fail();
    // Adopt a verified legacy file or recover after fsync succeeded but the
    // process exited before saving the corresponding head.
    if (list.length && (!saved || saved.count < list.length))
      writeJSON(head, { scope, count: list.length, hash: previous });
    return { list, previous };
  }
  function append(event) {
    const lock = path.join(directory, "activity.lock");
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
    } catch {
      throw new UserError("Activity journal busy. Check status before taking further action.");
    }
    try {
      const { previous, list } = entries();
      if (event.state === "pending" && list.some((e) => e.id === event.id))
        throw new UserError("Operation already submitted. Check status.");
      const content = { ...event, at: new Date().toISOString(), previous };
      const line = JSON.stringify({ ...content, checksum: digest(JSON.stringify(content)) });
      const fd = fs.openSync(
        file,
        fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW,
        0o600,
      );
      try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size + Buffer.byteLength(line) + 1 > 16 << 20) fail();
        fs.writeFileSync(fd, line + "\n");
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      writeJSON(head, { scope, count: list.length + 1, hash: digest(line) });
    } finally {
      fs.rmdirSync(lock);
    }
  }
  function inspect() {
    const { list, previous } = entries();
    return {
      events: list.slice(-1000).reverse(),
      total: list.length,
      checkpoint: previous ? "KP1." + scope + "." + list.length + "." + previous : null,
    };
  }
  function verify(checkpoint) {
    const parts =
      typeof checkpoint === "string" &&
      /^KP1\.([0-9a-f]{24})\.([1-9][0-9]{0,8})\.([a-f0-9]{64})$/.exec(checkpoint);
    if (!parts || parts[1] !== scope) invalid();
    const { list, previous } = entries(),
      n = Number(parts[2]);
    if (n > list.length || parts[3] !== (n === list.length ? previous : list[n].previous)) invalid();
    return { verified: n, total: list.length };
  }
  return { entries, append, inspect, verify };
};
