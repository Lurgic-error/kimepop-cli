const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const runtime = require("../gui/operation-runtime");

// Exercise real publication on a private filesystem. Only the package
// download and unavailable volume are simulated. The browser test with
// KP_INSTALL_TEST=1 separately runs actual npm and the generated service.
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-staging-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const stateDir = path.join(tmp, "private"),
    root = path.join(tmp, "inventory");
  const account = { runtime: "node", name: "inventory", nodeDatabase: "postgres", modules: [] };
  fs.mkdirSync(stateDir, { mode: 0o700 });
  execFileSync(process.execPath, [require.resolve("../bin/cli"), "new", "inventory", "--db", "postgres"], {
    cwd: tmp,
    stdio: "pipe",
  });
  const ctx = { root, stateDir, read: () => ({ revision: "v1" }) };
  const manifest = path.join(root, "package.json");
  const modules = path.join(root, "node_modules");
  const lock = path.join(root, "package-lock.json");
  const local = require("node:module").createRequire;
  t.mock.method(require("node:module"), "createRequire", (file) => {
    if (!file.startsWith(root + path.sep)) return local(file);
    return {
      resolve() {
        throw Error("No inherited packages");
      },
    };
  });
  let finish = () => {},
    stage;
  t.mock.method(runtime, "tool", async (exe, args, settings) => {
    assert.ok(args.includes("--ignore-scripts"));
    assert.equal(settings.env.HOME, settings.cwd);
    assert.ok(!Object.keys(settings.env).some((k) => /SECRET|TOKEN|RELEASE|AUTH|DATABASE|NODE_PATH/.test(k)));
    stage = settings.cwd;
    assert.equal(path.dirname(stage), stateDir);
    const pkg = JSON.parse(fs.readFileSync(path.join(stage, "package.json")));
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
      const dir = path.join(stage, "node_modules", dep);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "index.js"), "");
    }
    fs.writeFileSync(path.join(stage, "package-lock.json"), "{}");
    finish();
  });
  delete require.cache[require.resolve("../gui/project-packages")];
  const packages = require("../gui/project-packages");
  const plan = packages.inspect(ctx, account);
  assert.equal(plan.status, "missing");
  const decision = {
    action: "installPackages",
    id: randomUUID(),
    revision: "v1",
    confirmed: true,
    review: plan.review,
  };
  return {
    root,
    manifest,
    modules,
    lock,
    stateDir,
    ctx,
    inspect: () => packages.inspect(ctx, account),
    stage: () => stage,
    install: (done = () => {}) => {
      finish = done;
      return packages.install(ctx, account, decision, new AbortController().signal);
    },
  };
}

test("Setup recognises another volume before attempting to install any packages", (t) => {
  const service = fixture(t);
  const stat = fs.statSync;
  t.mock.method(fs, "statSync", (file, ...opts) => {
    const entry = stat(file, ...opts);
    if (file === service.stateDir) entry.dev++;
    return entry;
  });
  assert.equal(service.inspect().status, "manual");
  assert.equal(service.stage(), undefined);
});

test("Dependency staging cleanup cannot turn a published install into a failed one", async (t) => {
  const service = fixture(t);
  const remove = fs.rmSync;
  t.mock.method(fs, "rmSync", (file, ...options) => {
    if (file === service.stage()) throw Error("Private directory unavailable");
    return remove(file, ...options);
  });
  const result = await service.install();
  assert.equal(result.cleanupPending, true);
  assert.equal(fs.readFileSync(service.lock, "utf8"), "{}");
  assert.equal(fs.statSync(service.modules).isDirectory(), true);
});

test("A changed manifest cancels publication without replacing package files", async (t) => {
  const service = fixture(t);
  await assert.rejects(
    service.install(() => fs.appendFileSync(service.manifest, "\n")),
    /Review the saved project/,
  );
  assert.equal(fs.existsSync(service.lock) || fs.existsSync(service.modules), false);
  assert.equal(fs.existsSync(service.stage()), false);
});

test("Publication never replaces a competing lock or dependency folder", async (t) => {
  const service = fixture(t);
  await assert.rejects(
    service.install(() => fs.writeFileSync(service.lock, "authored")),
    /Review the saved project/,
  );
  assert.equal(fs.readFileSync(service.lock, "utf8"), "authored");
  fs.unlinkSync(service.lock);
  await assert.rejects(
    service.install(() => fs.mkdirSync(service.modules)),
    /Review the saved project/,
  );
  assert.deepEqual(fs.readdirSync(service.modules), []);
  assert.equal(fs.existsSync(service.lock), false);
});

test("A failed install rename removes only its own new lock", async (t) => {
  const service = fixture(t);
  const move = fs.renameSync;
  let conflict = false;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to !== service.modules) return move(from, to);
    if (conflict) {
      fs.unlinkSync(service.lock);
      fs.writeFileSync(service.lock, "replacement");
    }
    throw Error("Target unavailable");
  });
  await assert.rejects(service.install(), /Installation failed/);
  assert.equal(fs.existsSync(service.lock), false);
  conflict = true;
  await assert.rejects(service.install(), /Installation failed/);
  assert.equal(fs.readFileSync(service.lock, "utf8"), "replacement");
});
