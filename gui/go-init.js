// Desktop-only Go initialization. A native selection grants one short-lived
// review, never general access to a parent directory or a browser-supplied path.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { promisify, isDeepStrictEqual: same } = require("node:util");
const execute = promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const { withPrivateGo } = require("./go-declarations");
const { sourceFiles } = require("./project");
const { commit } = require("./source-files");
const expiresAfter = 5 * 60 * 1000;
const bad = () =>
  new UserError("Choose an empty local folder that you own. Remove hidden files or links and review again.");
const invalid = () => new UserError("Check the Go project options and review again.");
function reference(dir, empty) {
  try {
    if (
      !path.isAbsolute(dir) ||
      path.normalize(dir) !== dir ||
      fs.realpathSync(dir) !== dir ||
      path.dirname(dir) === dir
    )
      throw bad();
    const stat = fs.lstatSync(dir, { bigint: true });
    if (
      !stat.isDirectory() ||
      (typeof process.getuid === "function" &&
        (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o022n) !== 0n))
    )
      throw bad();
    if (empty && fs.readdirSync(dir).length) throw bad();
    return {
      dev: stat.dev,
      ino: stat.ino,
      birth: stat.birthtimeNs,
      mode: stat.mode,
      updated: stat.ctimeNs,
      modified: stat.mtimeNs,
    };
  } catch {
    throw bad();
  }
}
function summary(files) {
  const hash = createHash("sha256");
  for (const rel of [...files.keys()].sort()) {
    const entry = files.get(rel);
    hash.update(JSON.stringify([rel, entry.mode, entry.data.length])).update(entry.data);
  }
  return hash.digest("hex");
}

async function preview(dir, database, enterprise, signal) {
  const root = path.resolve(dir);
  const folder = reference(root, true),
    name = path.basename(root);
  if (!/^[a-z][a-z0-9-]{0,62}$/i.test(name))
    throw new UserError(
      "Choose a folder named with up to 63 letters, numbers and hyphens, starting with a letter.",
    );
  const cli = [process.env.KIMEPOP_GO || "kimepop-go"];
  const files = await withPrivateGo({ root, cli, signal }, async (binary, options) => {
    const run = async (dry) => {
      const args = [
        "--offline",
        "init",
        name,
        "--db",
        database,
        ...(enterprise ? ["--enterprise"] : []),
        ...(dry ? ["--dry-run"] : []),
      ];
      const { stdout } = await execute(binary, args, { ...options, timeout: 45000 });
      return stdout.trim().split(/\r?\n/).sort();
    };
    try {
      const plan = await run(true),
        saved = await run(false);
      const staged = sourceFiles(options.cwd);
      const config = JSON.parse(staged.get("kimepop.json").data);
      const output = [...staged.keys()].sort();
      if (
        !staged.has(".kimepop/state.json") ||
        config.name !== name ||
        config.database !== database ||
        !!config.enterprise !== enterprise ||
        !same(
          plan,
          output.map((rel) => "would create " + rel),
        ) ||
        !same(
          saved,
          output.map((rel) => "create " + rel),
        )
      )
        throw invalid();
      return staged;
    } catch {
      throw new UserError(
        "The installed Go CLI could not verify this project on a private copy. Check the project name and database.",
      );
    }
  });
  signal.throwIfAborted();
  if (!same(folder, reference(root, true))) throw bad();
  return {
    root,
    folder,
    files,
    signature: summary(files),
    id: randomUUID(),
    name,
    database,
    enterprise,
    count: files.size,
    until: Date.now() + expiresAfter,
    state: "ready",
  };
}
function finish(record, state, message) {
  record.state = state;
  record.message = message;
  record.files = null;
}
function result({ id, name, database, enterprise, count, state, message }) {
  return { id, name, database, enterprise, count, state, message };
}
function publish(entry) {
  const { root, folder, files, id } = entry;
  try {
    if (!same(reference(root, true), folder)) throw bad();
  } catch {
    return finish(
      entry,
      "rejected",
      "The selected folder changed. No files were created. Choose an empty folder again.",
    );
  }
  const check = () => {
    const current = reference(root, false);
    if (
      current.dev !== folder.dev ||
      current.ino !== folder.ino ||
      current.birth !== folder.birth ||
      current.mode !== folder.mode
    )
      throw bad();
    return current;
  };
  try {
    // Publish only reviewed additions, using the same exclusive, rollback-aware
    // writer as source reviews. It never replaces an existing file.
    commit(
      root,
      id,
      [...files].map(([rel, next]) => ({ rel, next })),
      undefined,
      () => {
        check();
        if (
          !same(fs.readdirSync(root), [".kimepop"]) ||
          !same(fs.readdirSync(path.join(root, ".kimepop")), [".gui-backups"])
        )
          throw bad();
        return () => {
          if (summary(sourceFiles(root)) !== entry.signature) throw bad();
          entry.saved = check();
        };
      },
    );
    finish(entry, "saved");
  } catch {
    finish(
      entry,
      "interrupted",
      "Initialization stopped. Inspect the chosen folder and its .kimepop backup before continuing. Do not repeat the write.",
    );
  }
}
module.exports = function initialize(choose, open) {
  const attempts = new Map();
  let choosing = false;
  return async function handle(data, session, signal) {
    for (const entry of attempts.values()) {
      if (entry.state === "ready" && entry.until <= Date.now())
        finish(entry, "expired", "The review expired. No files were created.");
    }
    const shape = (...keys) =>
      Object.keys(data).length === 1 + keys.length && keys.every((key) => Object.hasOwn(data, key));
    const { action, database, enterprise, id } = data;
    if (action === "preview") {
      if (session) return null;
      if (
        !shape("database", "enterprise") ||
        typeof enterprise !== "boolean" ||
        !(
          enterprise
            ? ["postgres", "sqlite"]
            : ["postgres", "sqlite", "mongodb", "mysql", "oracle", "sqlserver"]
        ).includes(database)
      )
        throw invalid();
      if (choosing) throw new UserError("Finish the open folder selection first.");
      if ([...attempts.values()].filter((a) => a.state === "ready").length >= 8)
        throw new UserError("Close an active Go folder review or let it expire before starting another.");
      choosing = true;
      try {
        const dir = await choose();
        if (!dir || signal.aborted) return { state: "cancelled" };
        const entry = await preview(dir, database, enterprise, signal);
        const token = randomUUID();
        attempts.set(token, entry);
        for (const [key, value] of attempts) {
          if (attempts.size <= 64) break;
          if (value.state !== "ready") attempts.delete(key);
        }
        return { ...result(entry), session: token, files: [...entry.files.keys()].sort() };
      } finally {
        choosing = false;
      }
    }
    const entry = attempts.get(session);
    if (!entry || entry.id !== id) return null;
    if (action === "apply" && shape("id", "confirmed") && data.confirmed === true) {
      if (entry.state === "ready") publish(entry);
    } else if (shape("id") && action === "cancel") {
      if (entry.state === "ready") finish(entry, "cancelled");
    } else if (shape("id") && action === "open" && entry.state === "saved") {
      if (
        !same(reference(entry.root, false), entry.saved) ||
        summary(sourceFiles(entry.root)) !== entry.signature
      )
        throw new UserError("The initialized service changed. Open the folder directly and check its files.");
      entry.project ??= open(entry.root);
      return { session: entry.project };
    } else if (!shape("id") || action !== "status") throw invalid();
    return result(entry);
  };
};
