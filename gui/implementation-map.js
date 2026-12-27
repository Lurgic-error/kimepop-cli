const { createHash } = require("node:crypto");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const { ownedFiles, unchanged, generated } = require("./source-ownership");
const { sourceOwner, fileIndex, compareImplementation } = require("./web/implementation-map.mjs");

// Take the paths and bytes exclusively from authorized snapshots. The map
// sends no source excerpts, directories outside the service or private settings.
function sourceFiles({ sources, view }, selected) {
  const files = [];
  for (const { name, owns, runtime } of view.services) {
    if (selected && !selected.has(name)) continue;
    const { dir, snap } = sources.get(name);
    const state = require("./project").checkedSnapshot(dir, snap.revision);
    const baseline = ownedFiles(state.files);
    const modules = new Set(owns);
    for (const [path, file] of state.files) {
      const module = sourceOwner(path, runtime, modules);
      if (module === null || generated(path, file)) continue;
      const origin = !Object.hasOwn(baseline, path) ? "local" : unchanged(baseline, path, file) ? "original" : "edited";
      files.push({ service:name, module, path, origin, sha256:createHash("sha256").update(file.data).digest("hex") });
    }
  }
  return files;
}

function assertLinked(snapshot, proposed) {
  const previous = new Map(snapshot.metadata.architecture?.requirements.map(r=>[r.id,r]));
  const changed = proposed.requirements.filter(r=>{
    if (!r.implementation) return false;
    const old = previous.get(r.id);
    return old?.service!==r.service || old.module!==r.module || !same(old.implementation,r.implementation);
  });
  if (!changed.length) return;
  const index = fileIndex(sourceFiles(snapshot,new Set(changed.map(r=>r.service))));
  for (const r of changed) {
    if (compareImplementation(r,index).status !== "matched")
      throw new UserError("Review the current source files for "+r.id+" before saving these links.");
  }
}

function inventory(snapshot) {
  const links = (snapshot.view.architecture?.requirements || []).filter(r=>r.implementation);
  if (!links.length) return [];
  const index = fileIndex(sourceFiles(snapshot,new Set(links.map(r=>r.service))));
  return links.map(r=>({
    id:r.id, service:r.service, module:r.module, kind:r.implementation.kind, dependency:r.implementation.dependency,
    ...compareImplementation(r,index),
  }));
}

module.exports = { sourceFiles, assertLinked, inventory };
