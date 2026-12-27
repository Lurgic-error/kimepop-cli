// Publish a reviewed source tree by renaming one private directory on the
// destination volume. The original checkout is never exchanged or edited.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const { put, sameFile } = require("./source-files");

const stat = (name) => fs.lstatSync(name, { bigint: true, throwIfNoEntry: false });
function unchanged(dir, expected) {
  const actual = stat(dir);
  return (
    expected?.isDirectory() &&
    actual?.isDirectory() &&
    actual.dev === expected.dev &&
    actual.ino === expected.ino &&
    fs.realpathSync(dir) === dir
  );
}

function reviewed(files, changes) {
  const next = new Map(files);
  const seen = new Set();
  for (const { rel, old, next: after } of changes) {
    if (seen.has(rel) || !same(files.get(rel), old ?? undefined))
      throw new UserError("The reviewed files changed. Reopen the original project and review again.");
    seen.add(rel);
    if (after) next.set(rel, after);
    else next.delete(rel);
  }
  const charge = require("./source-budget")();
  for (const [rel, file] of next) charge(file.data.length, rel);
  return next;
}

// A stage must contain precisely the approved entries. An ordinary project
// scan intentionally skips local settings, which would hide unexpected files
// here. Check one file at a time without retaining a second workspace image.
function matches(stage, prepared) {
  const parents = new Set();
  for (const name of prepared.keys()) {
    for (let i = name.lastIndexOf("/"); i > 0; i = name.lastIndexOf("/", i - 1))
      parents.add(name.slice(0, i));
  }
  let count = 0;
  function visit(dir, prefix) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix + item.name;
      const file = path.join(dir, item.name);
      if (item.isDirectory() && parents.has(rel)) {
        if (!visit(file, rel + "/")) return false;
      } else {
        const entry = prepared.get(rel);
        if (!entry || !item.isFile() || stat(file)?.nlink !== 1n || !sameFile(file, entry)) return false;
        count++;
      }
    }
    return true;
  }
  return visit(stage, "") && count === prepared.size;
}

// A lost response after rename must be reconciled using the original parent
// selected in the native picker. Do not follow a replacement directory link.
function checkPublished(parent, id, entries) {
  if (!path.isAbsolute(parent) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) return false;
  const base = path.join(fs.realpathSync(parent), "Kimepop-" + id);
  const dir = path.join(base, "source");
  const before = stat(dir);
  return unchanged(dir, before) && matches(dir, entries) && unchanged(dir, before);
}

module.exports = function publishCopy({ root, destination, id, files, changes, check }) {
  let parent,
    base,
    stage,
    target,
    parentInfo,
    baseInfo,
    stageInfo,
    publishing = false;
  const ours = () => baseInfo && unchanged(parent, parentInfo) && unchanged(base, baseInfo);
  const prepared = new Map();
  try {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) || !path.isAbsolute(destination))
      throw new UserError("Select a local parent folder for this reviewed copy.");
    const original = stat(root);
    parent = fs.realpathSync(destination);
    parentInfo = stat(parent);
    const rel = path.relative(root, parent);
    if (
      !parentInfo?.isDirectory() ||
      !(rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
    )
      throw new UserError("Choose a folder outside the original project.");
    const next = reviewed(files, changes);
    // Never reuse a prior directory, including a previous interrupted attempt.
    const name = "Kimepop-" + id;
    base = path.join(parent, name);
    stage = path.join(base, ".incomplete");
    target = path.join(base, "source");
    const receipt = { folder: name + "/source", files: next.size };
    if (!unchanged(parent, parentInfo)) throw Error();
    fs.mkdirSync(base, { mode: 0o700 });
    baseInfo = stat(base);
    if (!ours()) throw Error();
    fs.mkdirSync(stage, { mode: 0o700 });
    stageInfo = stat(stage);
    for (const [file, entry] of next) {
      put(stage, file, entry, true);
      prepared.set(file, entry);
    }
    check();
    if (!ours() || !unchanged(stage, stageInfo) || !matches(stage, prepared))
      throw new UserError(
        "The staged source changed. Check the private .incomplete folder before reviewing again.",
      );
    if (!unchanged(root, original) || !ours() || !unchanged(stage, stageInfo) || stat(target))
      throw new UserError("A selected folder changed. Reopen the project and choose a private folder.");
    publishing = true;
    fs.renameSync(stage, target);
    return receipt;
  } catch (error) {
    // A lost response from a remote volume cannot prove a rename failed.
    // Never remove the published folder or infer success from the original.
    try {
      if (publishing && (!ours() || !unchanged(stage, stageInfo) || stat(target))) throw Error();
      if (ours()) {
        if (stageInfo && unchanged(stage, stageInfo) && matches(stage, prepared))
          fs.rmSync(stage, { recursive: true });
        fs.rmdirSync(base);
      }
    } catch {
      if (publishing) throw Object.assign(Error("Check the copy folder."), { publicationUnknown: true });
      // A moved or non-empty folder may belong to another process.
    }
    throw Object.assign(
      error instanceof UserError
        ? error
        : new UserError(
            "Could not publish the source copy. Check the private folder, permissions and free space.",
          ),
      { beforeWrite: true },
    );
  }
};
module.exports.checkPublished = checkPublished;
