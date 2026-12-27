// Opt-in compatibility checks. Extract only the pinned release generators.
// All projects, upgrades, backups and recoveries live in temporary folders.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");
const gui = require("../../gui/server");
const releases = {
  "v3.3.1": "ad322cd9de6baf5e1b21e4e832930d92f978d6ca",
  "v3.3.2": "91fb4550597f4ad1ff930ab6c844dddbf7341688",
};
const marker = "customStockDecision67238";
const authored = "src/modules/ticket/use-cases/createTicket.js";
const policy = "src/local/rating.js";

function child(root, file) {
  assert.ok(file && !file.includes("\\") && !path.isAbsolute(file));
  assert.ok(file.split("/").every((part) => part && part !== "." && part !== ".."));
  return path.join(root, file);
}

function releasedCLI(tag, dir) {
  const root = path.resolve(__dirname, "../..");
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe", maxBuffer: 8 << 20 });
  const hash = releases[tag];
  assert.ok(hash);
  assert.equal(
    git("rev-parse", "refs/tags/" + tag + "^{commit}")
      .toString()
      .trim(),
    hash,
  );
  const source = path.join(dir, "compiler");
  const archive = git(
    "archive",
    "--format=zip",
    hash,
    "package.json",
    "package-lock.json",
    "bin",
    "commands",
    "generators",
    "templates",
    "utils",
  );
  for (const [name, bytes] of Object.entries(unzipSync(archive))) {
    if (name.endsWith("/")) continue;
    const file = child(source, name);
    fs.mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
    fs.writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
  }
  const pkg = require(path.join(source, "package.json"));
  assert.equal(pkg.version, tag.slice(1));
  const lock = require(path.join(source, "package-lock.json"));
  for (const name of Object.keys(pkg.dependencies))
    assert.equal(
      require(path.join(root, "node_modules", name, "package.json")).version,
      lock.packages["node_modules/" + name].version,
      "Use the release dependency for " + name,
    );
  return path.join(source, pkg.bin.kimepop);
}

function sourceTree(dir) {
  const result = {};
  for (const rel of fs.readdirSync(dir, { recursive: true })) {
    if (rel.startsWith(".kimepop/.gui-backups/")) continue;
    const file = child(dir, rel);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) continue;
    assert.ok(stat.isFile());
    result[rel] = [
      stat.mode,
      stat.uid,
      stat.gid,
      createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
    ];
  }
  return result;
}

// Upgrades cannot deactivate a newer framework by a one-click reversal.
// Follow the documented backup procedure in an independent disposable copy.
function recover({ dir, root }, backup, previous) {
  assert.match(backup, /^\.kimepop\/\.gui-backups\/[0-9a-f-]{36}$/);
  const originals = child(root, backup);
  const copy = path.join(dir, "recovery", path.basename(root));
  fs.cpSync(root, copy, { recursive: true, filter: (file) => path.basename(file) !== ".gui-backups" });
  const added = JSON.parse(fs.readFileSync(path.join(originals, "added.json")));
  assert.ok(Array.isArray(added));
  for (const rel of added) {
    assert.ok(!Object.hasOwn(previous, rel));
    fs.unlinkSync(child(copy, rel));
  }
  for (const [rel, entry] of Object.entries(sourceTree(originals))) {
    if (rel === "added.json") continue;
    assert.deepEqual(entry, previous[rel]);
    const target = child(copy, rel);
    fs.mkdirSync(path.dirname(target), { mode: 0o700, recursive: true });
    fs.copyFileSync(child(originals, rel), target);
  }
  assert.deepEqual(sourceTree(copy), previous);
  return copy;
}

async function edition(t, tag, extra = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-edition-")));
  const original = process.env;
  let host;
  t.after(async () => {
    if (host) await new Promise((ok) => host.close(ok));
    process.env = original;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env = { ...testEnvironment(original, dir), ...extra, NODE_ENV: "test", LOG_LEVEL: "silent" };
  const old = releasedCLI(tag, dir);
  const current = require.resolve("../../bin/cli");
  const run = (cwd, compiler, ...args) => {
    try {
      return execFileSync(process.execPath, [compiler, ...args], {
        cwd,
        stdio: "pipe",
        timeout: 90000,
      }).toString();
    } catch {
      throw Error("Local compatibility command failed at " + args[0]);
    }
  };
  assert.equal(run(dir, old, "--version").trim(), tag.slice(1));
  const originalRoot = path.join(dir, "baseline");
  const root = path.join(dir, "working", "baseline");
  run(dir, old, "create-project", "baseline");
  run(originalRoot, old, "add-module", "ticket", "--fields", "title:string!,rating:integer");
  run(originalRoot, old, "add-sub-module", "ticket", "remark", "--fields", "note:string!");
  fs.mkdirSync(path.join(originalRoot, "src", "local"));
  fs.writeFileSync(child(originalRoot, policy), "module.exports = rating => rating >= 3;\n");
  fs.appendFileSync(
    child(originalRoot, authored),
    "\nmodule.exports." + marker + " = require('../../../local/rating');\n",
  );
  const before = sourceTree(originalRoot);
  fs.cpSync(originalRoot, root, { recursive: true });
  assert.deepEqual(sourceTree(root), before);
  let selected = root;
  host = await gui({ port: 0, chooseFolder: async () => selected });
  const origin = "http://127.0.0.1:" + host.address().port;
  let token = "";
  const request = async (url, body = {}, expected = 200) => {
    const response = await fetch(origin + url, {
      method: "POST",
      headers: {
        origin,
        connection: "close",
        "content-type": "application/json",
        "x-kimepop-session": token,
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    assert.ok(!text.includes(marker), "Authored source appeared in the console payload");
    assert.equal(response.status, expected, url + " returned " + response.status);
    return expected === 200 ? JSON.parse(text) : null;
  };
  const open = async (copy = root) => {
    selected = copy;
    token = "";
    token = (await request("/choose")).session;
    return request("/project");
  };
  const verifyAuthored = () => {
    assert.deepEqual(sourceTree(originalRoot), before);
    const now = sourceTree(root);
    for (const rel of [authored, policy])
      assert.deepEqual(now[rel], before[rel], "Authored file changed " + rel);
    assert.equal(require(child(root, policy))(4), true);
  };
  return {
    dir,
    root,
    originalRoot,
    before,
    open,
    request,
    verifyAuthored,
    origin,
    session: () => token,
    old,
    current,
    run,
  };
}
module.exports = { edition, releases, sourceTree, recover, marker };
