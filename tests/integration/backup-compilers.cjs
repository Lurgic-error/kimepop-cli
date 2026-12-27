const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const profiles = require("../../scripts/gui-live/backup-compilers.cjs");

test("only an isolated history run can select distinct local backup compilers", (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-prior-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const make = (name, contents) => {
    const file = path.join(home, name);
    fs.writeFileSync(file, contents, { mode: 0o700 });
    return file;
  };
  const now = make("current", "current");
  const prior = make("prior", "prior");
  const duplicate = make("duplicate", "current");
  const env = { KP_PRIOR_GO_CLI: prior, KP_BACKUP_PROFILES: "history" };
  const select = (extra = {}, isolated = true) => profiles("go", [now], { ...env, ...extra }, isolated);
  for (const ordinary of [undefined, "both"]) {
    assert.deepEqual(select({ KP_BACKUP_PROFILES: ordinary }, false), [now]);
  }
  assert.throws(() => select({}, false), /isolated/);
  for (const invalid of [undefined, "", "local", home, path.join(home, "missing"), now, duplicate])
    assert.throws(() => select({ KP_PRIOR_GO_CLI: invalid }), /distinct local/);
  assert.deepEqual(select(), [prior]);
});

test("Node baseline selection checks the generator tree even when versions and entrypoints match", (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-prior-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const make = (owner, code) => {
    const root = path.join(home, owner);
    for (const folder of ["bin", "commands", "templates", "generators", "utils"]) {
      fs.mkdirSync(path.join(root, folder), { recursive: true });
      fs.writeFileSync(path.join(root, folder, "cli.js"), folder === "templates" ? code : "entry");
    }
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "kimepop", version: "3.3.2" }));
    return path.join(root, "bin", "cli.js");
  };
  const current = make("current", "latest");
  const prior = make("prior", "before");
  const duplicate = make("duplicate", "latest");
  const pick = (left) =>
    profiles(
      "node",
      [process.execPath, current],
      {
        KP_BACKUP_PROFILES: "history",
        KP_PRIOR_NODE_CLI: left,
      },
      true,
    );
  assert.throws(() => pick(duplicate), /distinct local/);
  assert.deepEqual(pick(prior), [process.execPath, prior]);
});
