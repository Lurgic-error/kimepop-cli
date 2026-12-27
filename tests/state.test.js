const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readState, recordAuthored, isUntouched, hashContent } = require("../utils/state");
const { UserError } = require("../utils/project");

test("state records and recognises untouched authored files", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  recordAuthored(root, "src/modules/a/README.md", "hello");
  assert.equal(readState(root).authored["src/modules/a/README.md"], hashContent("hello"));
  assert.equal(isUntouched(root, "src/modules/a/README.md", "hello"), true);
  assert.equal(isUntouched(root, "src/modules/a/README.md", "edited"), false);
  assert.equal(isUntouched(root, "src/modules/b/README.md", "hello"), false);
});

test("state paths are POSIX-relative and the file names the kimepop version only when asked to", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(readState(root).authored, {});
  recordAuthored(root, path.join("src", "modules", "a", "README.md"), "hello", { kimepopVersion: require("../package.json").version });
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, ".kimepop", "state.json"), "utf8"));
  assert.equal(onDisk.kimepopVersion, require("../package.json").version);
  assert.deepEqual(Object.keys(onDisk.authored), ["src/modules/a/README.md"]);
  assert.equal(hashContent("hello").length, 64);
});

test("a corrupt state.json throws a UserError naming the file, not a bare SyntaxError", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".kimepop"), { recursive: true });
  // A merge-conflict marker left in place is the realistic way this file
  // gets corrupted — a plain JSON.parse failure would otherwise surface as
  // a bare SyntaxError with no hint of which file, or how, to fix it.
  fs.writeFileSync(
    path.join(root, ".kimepop", "state.json"),
    '<<<<<<< HEAD\n{ "kimepopVersion": "3.1.0", "authored": {} }\n=======\n{ "kimepopVersion": "3.0.0", "authored": {} }\n>>>>>>> feature\n',
    "utf8"
  );
  assert.throws(() => readState(root), (error) => {
    assert.ok(error instanceof UserError, `expected a UserError, got ${error.constructor.name}`);
    assert.match(error.message, /\.kimepop[\\/]state\.json/);
    assert.match(error.message, /fix or delete/i);
    return true;
  });
});

test("hashContent normalises CRLF so a CRLF checkout hashes the same as LF", () => {
  const lf = "line one\nline two\n";
  const crlf = "line one\r\nline two\r\n";
  assert.equal(hashContent(crlf), hashContent(lf));
});

/* ---------- final wave: only create-project and upgrade set kimepopVersion ---------- */

test("recording authored files without a version omits kimepopVersion from a new state file", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  recordAuthored(root, [["src/modules/a/README.md", "hello"]]);
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, ".kimepop", "state.json"), "utf8"));
  assert.equal("kimepopVersion" in onDisk, false);
  assert.equal("kimepopVersion" in readState(root), false);
});

test("recording authored files without a version preserves the recorded kimepopVersion", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".kimepop"));
  fs.writeFileSync(path.join(root, ".kimepop", "state.json"), JSON.stringify({ kimepopVersion: "3.0.0", authored: {} }));
  recordAuthored(root, [["src/modules/a/README.md", "hello"]]);
  assert.equal(readState(root).kimepopVersion, "3.0.0");
});

test("generate keeps the project's recorded kimepopVersion; create-project records the installed one", async (t) => {
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-state-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = path.join(__dirname, "..", "bin", "cli.js");
  execFileSync("node", [cli, "create-project", "demo"], { cwd: dir, stdio: "ignore" });
  const root = path.join(dir, "demo");
  assert.equal(readState(root).kimepopVersion, require("../package.json").version);
  const file = path.join(root, ".kimepop", "state.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), kimepopVersion: "3.0.0" }));
  execFileSync("node", [cli, "add-module", "asset", "--fields", "name:string!"], { cwd: root, stdio: "ignore" });
  execFileSync("node", [cli, "generate"], { cwd: root, stdio: "ignore" });
  assert.equal(readState(root).kimepopVersion, "3.0.0");
});
