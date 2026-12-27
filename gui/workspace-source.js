// Regenerate the saved specifications in isolation. A workspace review must
// neither reserialize authored specs nor replace a member's pending edit.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const { put } = require("./source-files");
const { tool, toolEnvironment } = require("./operation-runtime");
const { fileReview } = require("./change-review");
const preview = require("./workspace-preview");

async function stage({ dir, snap }) {
  const project = require("./project");
  const owner = snap.design.name;
  const { files: before, sources } = project.checkedSnapshot(dir, snap.revision);
  const go = snap.design.runtime === "go";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-workspace-stage-"));
  const folder = path.join(tmp, owner);
  try {
    fs.mkdirSync(folder, { mode: 0o700 });
    for (const [rel, entry] of before) put(folder, rel, entry);
    try {
      await tool(
        go ? process.env.KIMEPOP_GO || "kimepop-go" : process.execPath,
        go ? ["generate"] : [require.resolve("../bin/cli"), "generate"],
        { cwd: folder, env: toolEnvironment(process.env) },
      );
    } catch {
      throw new UserError(
        "Could not generate " + owner + " in isolation. Check its specs, policies and local tools.",
      );
    }
    const after = project.sourceFiles(folder);
    const changes = [];
    for (const rel of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(rel),
        next = after.get(rel);
      if (!same(old, next)) changes.push({ rel, old, next });
    }
    if (changes.some((c) => /\.spec\.(json|js|yaml|yml)$/.test(c.rel)))
      throw new UserError("Generation changed a source spec. Review " + owner + " separately.");
    require("./source-ownership").protect(before, changes, sources, sources);
    // The saved declarations apply to both sides. A generated schema may
    // omit the original field's read permission, so it cannot approve itself.
    const files = fileReview(changes, {
      go,
      workspace: true,
      requested: new Set(),
      before: { files: before, sources },
      after: { files: after, sources },
    });
    files.forEach((row, i) => preview.describe(row, changes[i], { files: before, sources }, i));
    return { changes, files };
  } finally {
    fs.rmSync(tmp, { force: true, recursive: true });
  }
}

async function regenerate(sources, selection) {
  const changes = [],
    files = [];
  const pages = new Map();
  const { charge } = await require("./generation-archive").limits(
    os.tmpdir(),
    selection.map((s) => sources.get(s).snap.design),
  );
  let excerptBudget = 1 << 20;
  for (const name of selection) {
    const prefix = "services/" + name + "/";
    const result = await stage(sources.get(name));
    for (const item of result.files) {
      const preview = item.diff || item.outline;
      if (preview && Buffer.byteLength(preview) > excerptBudget) {
        delete item.diff;
        delete item.outline;
        if (item.preview.kind === "guide") item.preview.kind = "summary";
      } else if (preview) excerptBudget -= Buffer.byteLength(preview);
      if (item.preview.kind === "fields")
        pages.set(files.length, {
          owner: name,
          rel: item.path,
          module: item.module,
          count: item.preview.count,
          pages: item.preview.pages,
        });
      files.push({ ...item, path: prefix + item.path });
    }
    for (const entry of result.changes) {
      const rel = prefix + entry.rel;
      charge((entry.old?.data.length || 0) + (entry.next?.data.length || 0) + 1024 + Buffer.byteLength(rel));
      changes.push({ ...entry, rel });
    }
  }
  return { changes, files, pages };
}
module.exports = { regenerate };
