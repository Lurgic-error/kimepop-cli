// Both CLI launchers must use one operator's existing GUI recovery journal.
// Only the private generated fixture is interrupted. Recovery always targets
// a new, separate folder and must leave the whole mixed source tree intact.
const test = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { randomUUID, createHash } = require("node:crypto");
const { privateHome, interrupt } = require("../fixtures/source-history.cjs");
const { fixture } = require("../fixtures/database-review.cjs");
const { sourceFiles } = require("../../gui/project");
const binary = process.env.KIMEPOP_GO;
const nodeCli = require.resolve("../../bin/cli");
const skip =
  !(binary && process.env.KP_COMPANION_HISTORY === "1") &&
  "Use KP_COMPANION_HISTORY=1 and a current KIMEPOP_GO.";

function call(cwd, runtime, args, ok = true, env = {}) {
  const [bin, ...extra] = runtime === "go" ? [binary] : [process.execPath, nodeCli];
  const result = spawnSync(bin, [...extra, ...args], {
    cwd,
    timeout: 90000,
    encoding: "utf8",
    env: { ...process.env, KIMEPOP_NODE_CLI: nodeCli, ...env },
  });
  const label = runtime + " " + args[0];
  assert.ok(!result.error, label);
  assert.equal(result.status, ok ? 0 : 1, label);
  const output = result.stdout + result.stderr;
  assert.ok(
    !output.includes(cwd) && !/crmSurvey|private-input|module\.exports|\.spec\.|[a-f0-9]{64}/i.test(output),
    label + " must keep file names and source private",
  );
  if (!ok) {
    assert.equal(result.stdout, "");
    return result.stderr;
  }
  return JSON.parse(result.stdout);
}

function tree(root) {
  const h = createHash("sha256");
  for (const name of ["", ...fs.readdirSync(root, { recursive: true }).sort()]) {
    const file = path.join(root, name);
    const st = fs.lstatSync(file);
    assert.ok(st.isFile() || st.isDirectory());
    h.update(JSON.stringify([name, st.mode, st.isFile() ? st.size : null]));
    if (st.isFile()) h.update(fs.readFileSync(file));
  }
  return h.digest("hex");
}

for (const runtime of ["go", "node"]) {
  test(runtime + " CLI refuses duplicate source selectors without echoing them", { skip }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-history-check-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    privateHome(t, dir);
    for (const key of ["--id", "--before"]) {
      assert.match(
        call(dir, runtime, ["source-history", key, randomUUID(), key, "private-input"], false),
        /only once/i,
      );
    }
    assert.deepEqual(fs.readdirSync(dir), []);
  });
}

test(
  "Go CLI source recovery requires the matching installed companion even when a fallback is on PATH",
  { skip: skip || process.platform === "win32" },
  (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-history-cli-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    privateHome(t, dir);
    const root = path.join(dir, "service"),
      bin = path.join(dir, "trusted");
    fs.mkdirSync(root);
    fs.mkdirSync(bin);
    fs.symlinkSync(process.execPath, path.join(bin, "node"));
    fs.symlinkSync(nodeCli, path.join(bin, "kimepop"));
    const args = ["source-history"];
    // A valid installation may be found on PATH only when no explicit CLI
    // is configured. A relative project script must never replace it.
    const env = { PATH: bin, KIMEPOP_NODE_CLI: "" };
    assert.deepEqual(call(root, "go", args, true, env), { items: [] });
    const bad = call(root, "go", args, false, { ...env, KIMEPOP_NODE_CLI: "bin/cli.js" });
    assert.match(bad, /matching.*Node\.js/i);
    // A stale installation with a valid package declaration cannot take
    // precedence over the checked console design. Do not fall back silently.
    const stale = path.join(dir, "stale");
    const script = path.join(stale, "bin", "cli.js");
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.mkdirSync(path.join(stale, "gui", "web"), { recursive: true });
    fs.writeFileSync(
      path.join(stale, "package.json"),
      JSON.stringify({ name: "kimepop", bin: { kimepop: "bin/cli.js" } }),
    );
    for (const file of [
      script,
      path.join(stale, "gui", "server.js"),
      path.join(stale, "gui", "web", "design.mjs"),
    ])
      fs.writeFileSync(file, "");
    assert.match(call(root, "go", args, false, { ...env, KIMEPOP_NODE_CLI: script }), /matching.*Node\.js/i);
    assert.deepEqual(fs.readdirSync(root), []);
  },
);

for (const runtime of ["go", "node"]) {
  test(
    runtime + " interrupted source recovers identically via either CLI and leaves the mixed folder unchanged",
    { skip, timeout: 360000 },
    (t) => {
      const { root } = fixture(t, runtime, "index-pair", "sqlite");
      const stage = path.dirname(root);
      privateHome(t, stage);
      const before = sourceFiles(root);
      const { id, total } = interrupt(root);
      const mixed = tree(root);
      assert.equal(
        isDeepStrictEqual(before, sourceFiles(root)),
        false,
        "the interruption must leave a mixed service",
      );
      const other = path.join(stage, "separate");
      fs.mkdirSync(other);
      function checkSave(entry) {
        // Each CLI observes the same save at a new time. Verify this read's
        // timestamp separately and compare every stored value exactly.
        const started = Date.now();
        const { checkedAt, ...saved } = call(root, entry, ["source-history", "--id", id]);
        assert.ok(Date.parse(checkedAt) >= started && Date.parse(checkedAt) <= Date.now());
        return saved;
      }
      const original = checkSave("node");
      assert.equal(original.item.state, "unconfirmed");
      assert.deepEqual(original.source, { saved: 1, previous: total - 1, changed: 0 });
      assert.equal(original.backup.manifest, true);
      assert.equal(original.backup.verified, original.item.update + original.item.remove);
      assert.ok(original.backup.verified > 0);
      const history = ["source-history"];
      assert.equal(call(root, "go", history).items[0].id, id);
      assert.ok(isDeepStrictEqual(checkSave("go"), original));
      assert.deepEqual(call(root, "go", [...history, "--before", id]).items, []);
      call(root, "go", [...history, "--id", id, "--before", id], false);
      const recover = ["recover-source", id];
      const blocked = path.join(stage, "blocked");
      call(other, "go", [...recover, blocked], false);
      call(root, "go", [...recover, blocked], false, {
        KIMEPOP_GUI_HOME: path.join(stage, "other-operator"),
      });
      call(root, "go", ["recover-source", randomUUID(), blocked], false);
      call(root, "go", [...recover, path.join(root, "nested")], false);
      assert.equal(fs.existsSync(blocked), false);
      assert.equal(tree(root), mixed);
      for (const entry of ["go", "node"]) {
        const destination = path.join(stage, "recovered-" + entry);
        const receipt = call(root, entry, [...recover, destination]);
        assert.equal(receipt.id, id);
        assert.equal(receipt.files, before.size);
        assert.ok(isDeepStrictEqual(sourceFiles(destination), before), "verified recovery bytes and modes");
        assert.equal(fs.existsSync(path.join(destination, ".kimepop", ".gui-backups")), false);
        assert.equal(tree(root), mixed, "original files, modes and hidden recovery data must not change");
        const copy = tree(destination);
        call(root, entry, [...recover, destination], false);
        assert.equal(tree(destination), copy, "no destination overwrite");
      }
      assert.equal(tree(root), mixed, "original mixed service must remain byte-identical");
      assert.ok(isDeepStrictEqual(checkSave("go"), original));
      t.diagnostic(
        runtime +
          " · " +
          before.size +
          " files and modes in each recovered copy · original mixed folder unchanged",
      );
    },
  );
}
