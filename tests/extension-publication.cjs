const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const project = require("../gui/project");

const lock = "extensions.lock.json";
const staging = lock + ".ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const guard = "extensions.update";

function fixture(t, service = false) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-publication-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "sample");
  const cli = [process.env.KIMEPOP_GO || "kimepop-go"];
  if (service) execFileSync(cli[0], ["new", "sample", "--db", "sqlite"], { cwd: home, stdio: "pipe" });
  const dir = path.join(root, ".kimepop");
  fs.mkdirSync(dir, { recursive: true });
  const file = (name) => path.join(dir, name);
  // Reproduce the order observed while polling a real Go install. Let the
  // CLI's rename and cleanup finish after the OS supplied the old listing.
  function publish(after = () => {}) {
    fs.writeFileSync(file(guard), "");
    fs.writeFileSync(file(staging), "{}\n");
    const list = fs.readdirSync;
    let published = false;
    t.mock.method(fs, "readdirSync", function (folder, ...args) {
      const entries = list(folder, ...args);
      if (folder === dir && !published) {
        published = true;
        fs.renameSync(file(staging), file(lock));
        fs.unlinkSync(file(guard));
        after();
      }
      return entries;
    });
  }
  return { root, file, publish, cli };
}

test("an extension finishing during source inspection contributes the new manifest exactly once", (t) => {
  const { root, publish } = fixture(t);
  publish();
  const entries = project.sourceFiles(root);
  assert.deepEqual([...entries.keys()], [".kimepop/" + lock]);
  assert.equal(entries.get(".kimepop/" + lock).data.toString(), "{}\n");
});

test("an extension status poll refreshes the cached project revision at publication", (t) => {
  const { root, cli, publish, file } = fixture(t, true);
  fs.writeFileSync(file(lock), "{}");
  const service = project(root, cli);
  const previous = service.read().revision;
  publish();
  const updated = service.read().revision;
  assert.notEqual(updated, previous);
  assert.equal(updated, project(root, cli).read().revision);
  assert.equal(service.read().revision, updated);
});

test("a publication completing while the scanner reads another file triggers a fresh snapshot", (t) => {
  const { root, file } = fixture(t);
  fs.writeFileSync(file(guard), "");
  fs.writeFileSync(file(staging), "published");
  const note = path.join(root, "notes.md");
  fs.writeFileSync(note, "authored");
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", function (name, ...args) {
    if (name === note && fs.existsSync(file(staging))) {
      fs.renameSync(file(staging), file(lock));
      fs.unlinkSync(file(guard));
    }
    return read(name, ...args);
  });
  const entries = project.sourceFiles(root);
  assert.equal(entries.get(".kimepop/" + lock).data.toString(), "published");
  assert.deepEqual([...entries.keys()], [".kimepop/" + lock, "notes.md"]);
});

for (const persistent of [false, true])
  test("a manifest replaced between stat and read " + (persistent ? "twice requires refresh" : "is reread"), (t) => {
    const { root, file } = fixture(t);
    fs.writeFileSync(file(lock), "old");
    const read = fs.readFileSync;
    let reads = 0;
    t.mock.method(fs, "readFileSync", function (name, ...args) {
      if (name === file(lock) && (++reads === 1 || persistent)) {
        fs.writeFileSync(file(staging), "changed" + "!".repeat(reads));
        fs.renameSync(file(staging), name);
      }
      return read(name, ...args);
    });
    if (persistent) assert.throws(() => project.sourceFiles(root), /Project changed during inspection/);
    else assert.equal(project.sourceFiles(root).get(".kimepop/" + lock).data.toString(), "changed!");
    assert.equal(reads, 2);
  });

test("a simultaneous unrelated deletion still invalidates the extension scan", (t) => {
  const { root, file, publish } = fixture(t);
  fs.writeFileSync(file("notes.md"), "authored");
  publish(() => fs.unlinkSync(file("notes.md")));
  assert.throws(() => project.sourceFiles(root), /Project changed during inspection/);
});

test("an incomplete publication cannot be treated as a source without a lock", (t) => {
  const { root, file, publish } = fixture(t);
  publish(() => fs.unlinkSync(file(lock)));
  assert.throws(() => project.sourceFiles(root), /Project changed during inspection/);
});

test("the published entry still passes through the ordinary symbolic link check", (t) => {
  const { root, file, publish } = fixture(t);
  fs.writeFileSync(file("notes.md"), "authored");
  publish(() => {
    fs.unlinkSync(file(lock));
    fs.symlinkSync("notes.md", file(lock));
  });
  assert.throws(() => project.sourceFiles(root), /without symbolic links/);
});

test("an unfinished extension cannot enter a snapshot and unrelated matching files stay visible", (t) => {
  const { root, file } = fixture(t);
  fs.writeFileSync(file(staging), "in progress");
  fs.writeFileSync(file(guard), "");
  assert.throws(() => project.sourceFiles(root), /Project changed during inspection/);
  fs.unlinkSync(file(guard));
  assert.equal(project.sourceFiles(root).get(".kimepop/" + staging).data.toString(), "in progress");
  fs.writeFileSync(file(guard), "authored");
  assert.equal(project.sourceFiles(root).get(".kimepop/" + guard).data.toString(), "authored");
});
