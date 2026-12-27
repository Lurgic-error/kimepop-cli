// A standalone project uses the same business identities as a workspace.
// Treat its definition as reviewed source. A service never edits its parent.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const { ownersOf, validateArchitecture } = require("./web/project-model.mjs");
const { checkIdentities, routeFor } = require("./workspace-architecture");

const filename = "project.kimepop.json";
const limit = 16 << 20;
function read(files, design) {
  const source = files.get(filename);
  if (!source) return;
  try {
    if (source.data.length > limit) throw Error();
    const record = JSON.parse(source.data);
    // Older projects may contain a design export with this filename. Never
    // interpret it as an installed record, or replace it on the next review.
    if (record?.version === 1 && Array.isArray(record.modules) &&
        typeof record.name === "string" && !Object.hasOwn(record, "project")) return;
    validateArchitecture(record, ownersOf(design), design.modules, routeFor);
    design.architecture = record;
  } catch {
    throw new UserError("Check project.kimepop.json against this service's modules and fields before editing.");
  }
}

function prepare(files, before, editable, member) {
  const prior = before.architecture;
  const next = editable.architecture;
  if (same(prior, next)) return;
  if (member) throw new UserError("Open the workspace root to edit the project record.");
  if (!next) throw new UserError("Keep the installed project record and review changes to it.");
  if (files.has(filename) && !prior) throw new UserError("Move the existing design export out of project.kimepop.json before creating a project record.");
  checkIdentities(prior, next);
  const content = Buffer.from(JSON.stringify(next) + "\n");
  if (content.length > limit) throw new UserError("Keep the project record within 16 MiB.");
  return (stage) => {
    const target = path.join(stage,filename);
    if (prior) {
      const info = fs.lstatSync(target);
      if (!info.isFile() || info.nlink !== 1 || !files.get(filename).data.equals(fs.readFileSync(target)))
        throw new UserError("The staged project record changed. Review the service again.");
    }
    fs.writeFileSync(target,content,{flag:prior?"w":"wx",mode:0o644});
  };
}

module.exports = { filename, read, prepare };
