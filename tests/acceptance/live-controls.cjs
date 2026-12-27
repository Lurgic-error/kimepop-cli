// Match only browser scripts copied by scripts/verify-gui-live.sh. No database or
// browser is opened here. A real live run provides its own outcome assertions.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { liveSource } = require("../../scripts/acceptance/observe-controls.cjs");
const root = fs.realpathSync(path.resolve(__dirname, "../.."));
const source = path.join(root, "scripts/gui-live");

function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-control-live-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const temp = path.join(base, "tmp");
  const trace = path.join(base, "trace");
  const cwd = path.join(temp, "kp-gui-live.abC23Wz0");
  for (const dir of [temp, trace, cwd]) fs.mkdirSync(dir, { mode: 0o700 });
  for (const name of fs.readdirSync(source).filter((f) => f.endsWith(".cjs")))
    fs.copyFileSync(path.join(source, name), path.join(cwd, name));
  const env = {
    R: root,
    TMPDIR: temp,
    KP_LIVE_FIXTURE: "1",
    KP_CONTROL_LIVE_ROOT: temp,
    KP_CONTROL_EVIDENCE: trace,
    NODE_PATH: path.dirname(path.dirname(require.resolve("playwright/package.json"))),
  };
  const file = path.join(cwd, "record-files.cjs");
  return { file, cwd, env };
}

test("bind only a private live runner's matching browser script to its source", (t) => {
  const { file, cwd, env } = fixture(t);
  const match = liveSource(file, cwd, env);
  assert.equal(match.file, path.join(source, "record-files.cjs"));
  assert.equal(match.unchanged(), true);
  for (const name of ["KP_CONTROL_LIVE_ROOT", "KP_CONTROL_EVIDENCE", "KP_LIVE_FIXTURE", "R", "TMPDIR"]) {
    assert.equal(liveSource(file, cwd, { ...env, [name]: undefined }), null);
  }
  assert.equal(liveSource(file, root, env), null);
  assert.equal(liveSource(file, cwd, { ...env, R: cwd }), null);
  assert.equal(liveSource(file, cwd, { ...env, KP_CONTROL_LIVE_ROOT: path.dirname(env.TMPDIR) }), null);
  assert.equal(liveSource(path.join(cwd, "env.cjs"), cwd, env), null);
  for (const dir of [env.KP_CONTROL_LIVE_ROOT, cwd, env.KP_CONTROL_EVIDENCE]) {
    fs.chmodSync(dir, 0o750);
    assert.equal(liveSource(file, cwd, env), null);
    fs.chmodSync(dir, 0o700);
  }
});

test("reject changed scripts, changed live helpers, missing files and links before or during a run", (t) => {
  const { file, cwd, env } = fixture(t);
  for (const target of [file, path.join(cwd, "env.cjs")]) {
    const original = path.join(source, path.basename(target));
    const match = liveSource(file, cwd, env);
    fs.appendFileSync(target, "\n// changed\n");
    assert.equal(match.unchanged(), false);
    assert.equal(liveSource(file, cwd, env), null);
    fs.unlinkSync(target);
    assert.equal(liveSource(file, cwd, env), null);
    fs.symlinkSync(original, target);
    assert.equal(liveSource(file, cwd, env), null);
    fs.unlinkSync(target);
    fs.copyFileSync(original, target);
    fs.linkSync(target, target + ".other");
    assert.equal(liveSource(file, cwd, env), null);
    fs.unlinkSync(target + ".other");
    assert.equal(liveSource(file, cwd, env).unchanged(), true);
  }
});

test("the preload activates only for an explicitly opted-in matching live worker", (t) => {
  const { file, cwd, env } = fixture(t);
  const probe = (options) => {
    const code = [
      "const chromium = require(process.argv[2]).chromium;",
      "const before = chromium.launch;",
      "require(process.argv[3]);",
      "process.stdout.write(chromium.launch === before ? 'idle' : 'enabled');",
    ].join("\n");
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        code,
        file,
        require.resolve("playwright"),
        require.resolve("../../scripts/acceptance/observe-controls.cjs"),
      ],
      { cwd, env: options, timeout: 15000, encoding: "utf8" },
    );
    assert.equal(result.status, 0);
    return result.stdout;
  };
  assert.equal(probe({ ...env, KP_CONTROL_LIVE_ROOT: undefined }), "idle");
  assert.equal(probe(env), "enabled");
  fs.appendFileSync(file, "\n");
  assert.equal(probe(env), "idle");
  assert.deepEqual(fs.readdirSync(env.KP_CONTROL_EVIDENCE), []);
});
