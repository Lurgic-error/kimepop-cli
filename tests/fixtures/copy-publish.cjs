// Only this isolated test process exits immediately around a real rename.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

function inputs(directory) {
  const root = fs.realpathSync(path.join(directory, "input"));
  const destination = fs.realpathSync(path.join(directory, "out"));
  const id = "74d010b6-e063-44df-a4a1-493c7ccb7721";
  const files = require("../../gui/project").sourceFiles(root);
  const entry = (text) => ({ data: Buffer.from(text), mode: 0o644 });
  const changes = [
    { rel: "value.txt", old: files.get("value.txt"), next: entry("new") },
    { rel: "old.txt", old: files.get("old.txt") },
    { rel: "sub/new.js", next: entry("added") },
  ];
  return { root, destination, id, files, changes, check() {} };
}

if (require.main === module) {
  const [directory, when] = process.argv.slice(2);
  assert.ok(path.basename(directory).startsWith("kp-copy-"));
  const params = inputs(directory);
  const rename = fs.renameSync;
  fs.renameSync = function (from, to) {
    const parent = path.join(params.destination, "Kimepop-" + params.id);
    assert.equal(from, path.join(parent, ".incomplete"));
    assert.equal(to, path.join(parent, "source"));
    if (when === "before") process.exit(34);
    rename(from, to);
    if (when === "after") process.exit(35);
    if (when === "lost") throw Error("Lost filesystem acknowledgement");
  };
  if (when === "lost") {
    assert.throws(
      () => require("../../gui/source-copy")(params),
      (error) => error.publicationUnknown === true,
    );
    process.exit(36);
  }
  require("../../gui/source-copy")(params);
  process.exit(87);
}
module.exports = inputs;
