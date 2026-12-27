const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { sourceFiles } = require("../gui/project");
const fixture = require("./fixtures/go-init.cjs");
const enabled = { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 90000 };

test(
  "Go init needs the desktop chooser, a private review and fresh approval, then opens only its own new service",
  enabled,
  async (t) => {
    const f = await fixture(t);
    const { root, call, review } = f;
    assert.equal((await fetch(f.origin)).headers.get("X-Kimepop-Go-Init"), "available");
    await call(review, "", 403, "/go-init", "http://localhost:1");
    await call({ ...review, root }, "", 422);
    await call({ ...review, name: "untitled" }, "", 422);
    await call({ ...review, database: "mongo://example" }, "", 422);
    await call({ ...review, database: "mysql", enterprise: true }, "", 422);
    await call(
      JSON.stringify(review).replace('"database":', '"data\\u0062ase":"sqlite","database":'),
      "",
      400,
    );
    assert.equal(f.picks(), 0);
    f.select(null);
    assert.deepEqual(await call(review), { state: "cancelled" });
    f.select(root);
    const plan = await call(review);
    assert.equal(plan.state, "ready");
    assert.equal(plan.name, "catalogue");
    assert.equal(plan.database, "sqlite");
    assert.equal(plan.enterprise, false);
    assert.ok(
      plan.files.includes("kimepop.json") &&
        plan.files.includes(".kimepop/state.json") &&
        plan.files.includes("main.go"),
    );
    assert.deepEqual(fs.readdirSync(root), []);
    const token = plan.session,
      id = plan.id;
    assert.ok(token && id && token !== id);
    const apply = { action: "apply", id, confirmed: true };
    const status = { action: "status", id };
    await call(apply, "", 403);
    await call(apply, id, 403);
    await call({ ...apply, id: token }, token, 403);
    await call({ ...apply, root }, token, 422);
    await call({ action: "apply", id }, token, 422);
    await call({ action: "open", id }, token, 422);
    assert.equal((await call(status, token)).state, "ready");
    assert.deepEqual(fs.readdirSync(root), []);
    const first = await call(apply, token);
    assert.equal(first.state, "saved");
    assert.equal(first.count, plan.files.length);
    assert.deepEqual(await call(status, token), first);
    assert.deepEqual(await call(apply, token), first);
    const { session } = await call({ action: "open", id }, token);
    const result = await call({}, session, 200, "/project");
    assert.equal(result.design.name, "catalogue");
    assert.equal(result.design.runtime, "go");
    assert.equal(result.design.database, "sqlite");
    const other = path.join(f.base, "expected");
    fs.mkdirSync(other);
    assert.equal(
      spawnSync(process.env.KIMEPOP_GUI_TEST_GO, ["--offline", "init", "catalogue", "--db", "sqlite"], {
        cwd: other,
      }).status,
      0,
    );
    assert.deepEqual(sourceFiles(root), sourceFiles(other));
    await call(review, "", 422);
    await call(review, session, 403);
    assert.equal(fs.lstatSync(root).mode & 0o777, 0o700);
    fs.appendFileSync(path.join(root, "main.go"), "\n// Local edit\n");
    await call({ action: "open", id }, token, 422);
  },
);

test(
  "Go init refuses links, stale and replaced folders and cannot execute a withdrawn or unrelated review",
  enabled,
  async (t) => {
    const { root, base, call, review, select } = await fixture(t);
    const alias = path.join(base, "another");
    fs.symlinkSync(root, alias, "dir");
    select(alias);
    await call(review, "", 422);
    select(root);
    fs.writeFileSync(path.join(root, ".hidden"), "Keep this");
    await call(review, "", 422);
    assert.equal(fs.readFileSync(path.join(root, ".hidden"), "utf8"), "Keep this");
    fs.unlinkSync(path.join(root, ".hidden"));
    const stale = await call({ ...review, database: "mongodb" });
    const replaced = await call({ ...review, database: "postgres", enterprise: true });
    const step = (plan, action, expected = 200) =>
      call(
        { action, id: plan.id, ...(action === "apply" ? { confirmed: true } : {}) },
        plan.session,
        expected,
      );
    await call({ action: "apply", id: stale.id, confirmed: true }, replaced.session, 403);
    fs.writeFileSync(path.join(root, "notes.txt"), "Preserve");
    assert.equal((await step(stale, "apply")).state, "rejected");
    assert.equal((await step(stale, "status")).state, "rejected");
    assert.deepEqual(fs.readdirSync(root), ["notes.txt"]);
    fs.renameSync(root, path.join(base, "original"));
    fs.mkdirSync(root);
    assert.equal((await step(replaced, "apply")).state, "rejected");
    assert.deepEqual(fs.readdirSync(root), []);
    const unused = await call({ ...review, database: "mysql" });
    assert.equal((await step(unused, "cancel")).state, "cancelled");
    assert.equal((await step(unused, "apply")).state, "cancelled");
    assert.deepEqual(fs.readdirSync(root), []);
  },
);

test("Go init is unavailable in a host without a folder chooser", enabled, async (t) => {
  const { call, review, origin } = await fixture(t, { chooseFolder: null });
  assert.equal((await fetch(origin)).headers.get("X-Kimepop-Go-Init"), null);
  await call(review, "", 403);
});

test(
  "Go init refuses an expired selection and rolls back only its own additions after a late collision",
  enabled,
  async (t) => {
    const { root, call, review } = await fixture(t);
    const old = await call(review);
    const now = Date.now;
    let expired;
    try {
      Date.now = () => now() + 301000;
      expired = await call({ action: "apply", id: old.id, confirmed: true }, old.session);
    } finally {
      Date.now = now;
    }
    assert.equal(expired.state, "expired");
    assert.deepEqual(fs.readdirSync(root), []);
    const plan = await call(review);
    const link = fs.linkSync;
    const owner = path.join(root, "README.md");
    let collision = false;
    const apply = { action: "apply", id: plan.id, confirmed: true };
    let result;
    try {
      fs.linkSync = (from, to) => {
        if (to === owner) {
          fs.writeFileSync(to, "Preserve developer work", { flag: "wx" });
          collision = true;
        }
        return link(from, to);
      };
      result = await call(apply, plan.session);
    } finally {
      fs.linkSync = link;
    }
    assert.equal(collision, true);
    assert.equal(result.state, "interrupted");
    assert.deepEqual(await call({ action: "status", id: plan.id }, plan.session), result);
    assert.deepEqual(await call(apply, plan.session), result);
    assert.equal(fs.readFileSync(owner, "utf8"), "Preserve developer work");
    assert.deepEqual(fs.readdirSync(root).sort(), [".kimepop", "README.md"]);
    assert.ok(!fs.existsSync(path.join(root, ".kimepop/state.json")));
  },
);
