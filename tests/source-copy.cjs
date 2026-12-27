const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const test = require("node:test");
const { fixture } = require("./fixtures/database-review.cjs");
const { host, privateHome } = require("./fixtures/source-history.cjs");
const { sourceFiles } = require("../gui/project");
const workspace = require("./workspace-fixture.cjs");
const { spawnSync } = require("node:child_process");
const publish = require("../gui/source-copy");
const inputs = require("./fixtures/copy-publish.cjs");

function separateParent(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-copy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  privateHome(t, dir);
  const out = path.join(dir, "chosen");
  fs.mkdirSync(out);
  return out;
}

function isolated(t) {
  const directory = path.dirname(separateParent(t));
  const root = path.join(directory, "input");
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(directory, "out"));
  fs.writeFileSync(path.join(root, "value.txt"), "prior");
  fs.writeFileSync(path.join(root, "old.txt"), "remove");
  fs.writeFileSync(path.join(root, "authored.js"), "kept", { mode: 0o700 });
  return { directory, ...inputs(directory) };
}

for (const [when, expected] of [
  ["before", 34],
  ["after", 35],
  ["lost", 36],
]) {
  test("an interruption " + when + " publication never exposes half a reviewed tree", (t) => {
    const { directory, root, files, id, destination } = isolated(t);
    const processResult = spawnSync(
      process.execPath,
      [require.resolve("./fixtures/copy-publish.cjs"), directory, when],
      { timeout: 30000 },
    );
    assert.equal(processResult.status, expected);
    const base = path.join(destination, "Kimepop-" + id);
    const source = path.join(base, "source");
    assert.deepEqual(fs.readdirSync(base), when === "before" ? [".incomplete"] : ["source"]);
    if (when !== "before") {
      const result = sourceFiles(source);
      assert.deepEqual([...result.keys()], ["authored.js", "sub/new.js", "value.txt"]);
      assert.deepEqual(result.get("authored.js"), files.get("authored.js"));
      assert.equal(result.get("value.txt").data.toString(), "new");
      assert.equal(result.get("sub/new.js").data.toString(), "added");
    }
    assert.deepEqual(sourceFiles(root), files);
    assert.throws(
      () => publish(inputs(directory)),
      (err) => err.beforeWrite === true,
    );
    assert.deepEqual(fs.readdirSync(base), when === "before" ? [".incomplete"] : ["source"]);
  });
}

test("a refused check or unsafe destination cannot change the project or replace an existing folder", (t) => {
  const data = isolated(t);
  const { directory, root, destination, id, files } = data;
  const link = path.join(directory, "alias");
  fs.symlinkSync(root, link, "junction");
  for (const parent of [root, link, "relative"])
    assert.throws(
      () => publish({ ...data, destination: parent }),
      (err) => err.beforeWrite === true,
    );
  assert.throws(
    () =>
      publish({
        ...data,
        check() {
          throw Error("changed");
        },
      }),
    (err) => err.beforeWrite === true,
  );
  assert.deepEqual(fs.readdirSync(destination), []);
  assert.throws(
    () => publish({ ...data, changes: [{ rel: "old.txt", next: files.get("value.txt") }] }),
    /reviewed files changed/,
  );
  const reserved = path.join(destination, "Kimepop-" + id);
  fs.mkdirSync(reserved);
  fs.writeFileSync(path.join(reserved, "authored.md"), "retained");
  assert.throws(
    () => publish(data),
    (err) => err.beforeWrite === true,
  );
  assert.equal(fs.readFileSync(path.join(reserved, "authored.md"), "utf8"), "retained");
  assert.deepEqual(sourceFiles(root), files);
});

for (const name of ["value.txt", ".env.local"]) {
  test("a concurrent edit to staged " + name + " prevents publication and survives cleanup", (t) => {
    const data = isolated(t);
    const base = path.join(data.destination, "Kimepop-" + data.id);
    const changed = path.join(base, ".incomplete", name);
    const check = () => fs.writeFileSync(changed, "separate local edit");
    assert.throws(
      () => publish({ ...data, check }),
      (err) => err.beforeWrite === true,
    );
    assert.equal(fs.existsSync(path.join(base, "source")), false);
    assert.equal(fs.readFileSync(changed, "utf8"), "separate local edit");
    assert.deepEqual(sourceFiles(data.root), data.files);
  });
}

test("a cancelled or stale folder selection never authorizes an in-place fallback", async (t) => {
  const parent = separateParent(t);
  const { root } = fixture(t, "node", "index-pair", "sqlite");
  const before = sourceFiles(root);
  let count = 0;
  let selected, release;
  const started = new Promise((resolve) => (selected = resolve));
  const wait = new Promise((resolve) => (release = resolve));
  const app = await host(root, async () => {
    if (++count === 1) return null;
    selected();
    return wait;
  });
  t.after(app.close);
  const cancelled = await app.plan();
  await app.request("/apply/copy", { id: cancelled.id }, 422);
  const status = await app.request("/apply/status", { id: cancelled.id });
  assert.equal(status.state, "rejected");
  assert.match(status.message, /cancelled/);
  await app.request("/apply", { id: cancelled.id }, 422);
  assert.deepEqual(sourceFiles(root), before);
  const { id } = await app.plan();
  const inFlight = app.request("/apply/copy", { id }, 422);
  await started;
  try {
    assert.equal((await app.request("/apply/status", { id })).state, "running");
    await app.request("/apply", { id }, 409);
    await app.request("/apply/copy", { id }, 409);
    fs.writeFileSync(path.join(root, "newer.txt"), "manual edit");
  } finally {
    release(parent);
  }
  await inFlight;
  assert.equal((await app.request("/apply/status", { id })).state, "rejected");
  assert.equal(fs.readFileSync(path.join(root, "newer.txt"), "utf8"), "manual edit");
  assert.deepEqual(fs.readdirSync(parent), []);
  assert.equal(count, 2);
});

test("an unreadable revision while the chooser is open is a confirmed refusal before publication", async (t) => {
  const parent = separateParent(t);
  const { root } = fixture(t, "node", "index-pair", "sqlite");
  const before = sourceFiles(root);
  const alias = path.join(root, "new-link");
  const app = await host(root, async () => {
    fs.symlinkSync("package.json", alias);
    return parent;
  });
  t.after(app.close);
  const { id } = await app.plan();
  await app.request("/apply/copy", { id }, 422);
  assert.equal((await app.request("/apply/status", { id })).state, "rejected");
  assert.equal(fs.readlinkSync(alias), "package.json");
  assert.deepEqual(fs.readdirSync(parent), []);
  fs.unlinkSync(alias);
  assert.deepEqual(sourceFiles(root), before);
  await app.request("/apply", { id }, 422);
});

test("the native publication chooser describes the write and accepts no browser argument", async () => {
  const picker = require("../gui/folder-picker")({
    platform: "darwin",
    env: {},
    exists: () => true,
    purpose: "source-copy",
    run: async (exe, args, opts) => {
      assert.match(args.join(" "), /new source copy/i);
      assert.doesNotMatch(args.join(" "), /untrusted-path/);
      assert.equal(opts.shell, false);
      return { stdout: "/local/selected\n" };
    },
  });
  assert.equal(await picker("untrusted-path"), "/local/selected");
});

for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"]) {
  test(
    runtime + " publishes a complete reviewed source copy once without writing the input checkout",
    async (t) => {
      const parent = separateParent(t);
      const { root } = fixture(t, runtime, "index-pair", "sqlite");
      fs.writeFileSync(path.join(root, "handwritten.md"), "Authored example");
      fs.writeFileSync(path.join(root, ".env.production"), "EXAMPLE=unpublished");
      fs.writeFileSync(path.join(root, "scratch.sqlite"), "excluded");
      const prior = sourceFiles(root);
      let choices = 0;
      const app = await host(root, async () => {
        choices++;
        return parent;
      });
      t.after(app.close);
      const before = await app.request("/project");
      const review = await app.plan();
      assert.equal(review.copyAvailable, true, "The review must offer an independent destination");
      const id = review.id;
      await app.request("/apply/copy", { id }, 403, "");
      await app.request("/apply/copy", { id, path: "untrusted-path" }, 400);
      assert.equal(choices, 0);
      const response = await app.request("/apply/copy", { id });
      assert.equal(response.state, "copied");
      assert.equal(response.folder, "Kimepop-" + id + "/source");
      assert.equal(response.count, review.files.length);
      assert.ok(!JSON.stringify(response).includes(parent));
      const dest = path.join(parent, response.folder);
      assert.deepEqual(fs.readdirSync(path.dirname(dest)), ["source"]);
      assert.ok(!fs.existsSync(path.join(dest, ".env.production")));
      assert.ok(!fs.existsSync(path.join(dest, "scratch.sqlite")));
      assert.equal(fs.readFileSync(path.join(dest, "handwritten.md"), "utf8"), "Authored example");
      const published = sourceFiles(dest);
      for (const f of review.files) assert.notDeepEqual(published.get(f.path), prior.get(f.path), f.path);
      assert.equal((await app.request("/apply/status", { id })).state, "copied");
      assert.equal((await app.request("/apply/copy", { id })).state, "copied");
      assert.equal((await app.request("/apply", { id })).state, "copied");
      assert.equal(choices, 1);
      assert.deepEqual(sourceFiles(root), prior);
      assert.ok(!fs.existsSync(path.join(root, ".kimepop", ".gui-backups")));
      assert.equal((await app.request("/project")).revision, before.revision);
      const second = await host(dest);
      t.after(second.close);
      assert.notEqual((await second.request("/project")).revision, before.revision);
      assert.equal((await second.plan()).files.length > 0, true);
      const session = await app.open();
      await app.request("/apply/copy", { id }, 422, session);
      assert.equal(choices, 1);
    },
  );
}

test("workspace publication carries reviewed services together and excludes undeclared neighbors", async (t) => {
  const parent = separateParent(t);
  const app = await workspace(t, "node", undefined, { chooseCopyParent: async () => parent });
  const prior = await app.read();
  fs.mkdirSync(path.join(app.root, "unrelated"));
  fs.writeFileSync(path.join(app.root, "unrelated", "unseen.txt"), "private");
  const plan = await app.review(prior, {
    operation: "service",
    name: "billing",
    runtime: "node",
    database: "sqlite",
    port: 5566,
    module: "invoice",
  });
  assert.equal(plan.copyAvailable, true);
  const copied = await app.request("/apply/copy", { id: plan.id });
  assert.equal(copied.state, "copied");
  const dest = path.join(parent, copied.folder);
  assert.ok(!fs.existsSync(path.join(dest, "unrelated")));
  assert.ok(!fs.existsSync(path.join(dest, ".kimepop-workspace.lock")));
  assert.ok(!fs.existsSync(path.join(app.root, "services", "billing")));
  assert.equal((await app.read()).revision, prior.revision);
  const published = await host(dest);
  t.after(published.close);
  const next = await published.request("/project");
  assert.deepEqual(
    next.services.map((x) => x.name),
    [...prior.services.map((x) => x.name), "billing"],
  );
});
