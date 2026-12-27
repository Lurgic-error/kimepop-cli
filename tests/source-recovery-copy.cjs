const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { fixture } = require("./fixtures/database-review.cjs");
const { host, privateHome, interrupt } = require("./fixtures/source-history.cjs");
const files = require("../gui/project").sourceFiles;
const route = "/source/recovery";
const runtimes = process.env.KIMEPOP_GO ? ["node", "go"] : ["node"];
function setup(t, runtime = "node") {
  const { root } = fixture(t, runtime, "index-pair", "sqlite");
  const parent = fs.realpathSync(path.dirname(root));
  privateHome(t, parent);
  fs.writeFileSync(path.join(root, ".env.local"), "SYNTHETIC_MARKER=local-only");
  fs.writeFileSync(path.join(root, "run-local.sh"), "echo fixture\n", { mode: 0o700 });
  const original = files(root);
  const { id, total } = interrupt(root);
  return { root, parent, original, id, total, current: files(root) };
}
for (const runtime of runtimes)
  test(
    runtime + " recovers a reviewed copy after an interrupted save, only once, using a local folder picker",
    { timeout: 175000 },
    async (t) => {
      const { root, parent, original, id, total, current } = setup(t, runtime);
      let selections = 0,
        resolve;
      const choice = new Promise((r) => {
        resolve = r;
      });
      const app = await host(root, async () => {
        selections++;
        return choice;
      });
      t.after(app.close);
      const { request } = app;
      const detail = async () => (await request("/source/history", { id })).recovery;
      const review = { action: "review", id };
      await request(route, review, 403, "");
      await request(route, { ...review, destination: parent }, 422);
      await request(route, { ...review, id: randomUUID() }, 422);
      await request(route, { action: "publish", id, attempt: id }, 422);
      const result = await request(route, review);
      const { attempt } = result;
      assert.equal(result.state, "ready");
      assert.notEqual(id, attempt);
      assert.match(attempt, /^[a-f0-9-]{36}$/);
      assert.equal(result.files, original.size);
      assert.equal(result.reviewed, total);
      assert.doesNotMatch(
        JSON.stringify(result),
        /\.env|index-pair|module\.exports|field-review|[\\/]|[a-f0-9]{64}/,
      );
      assert.equal(selections, 0);
      const publish = { action: "publish", id, attempt };
      await request(route, { ...publish, path: parent }, 422);
      await request(route, { ...publish, id: randomUUID() }, 422);
      await request(route, { ...publish, attempt: randomUUID() }, 422);
      const raw = await fetch(app.origin + route, {
        method: "POST",
        headers: { origin: app.origin, "content-type": "application/json", "x-kimepop-session": app.session },
        body: '{"id":"' + id + '",' + JSON.stringify(publish).slice(1),
      });
      assert.equal(raw.status, 400);
      await raw.body.cancel();
      const sending = request(route, publish);
      const until = Date.now() + 4000;
      try {
        while (!selections && Date.now() < until) await new Promise((r) => setTimeout(r, 30));
        assert.equal((await detail()).state, "choosing");
      } finally {
        resolve(parent);
      }
      const saved = await sending;
      assert.equal(saved.state, "copied");
      assert.equal(saved.attempt, attempt);
      const copy = path.join(parent, "Kimepop-" + attempt, "source");
      assert.deepEqual(files(copy), original);
      assert.equal(fs.existsSync(path.join(copy, ".env.local")), false);
      assert.equal(fs.existsSync(path.join(copy, ".kimepop/.gui-backups")), false);
      assert.deepEqual(files(root), current);
      assert.deepEqual(await request(route, publish), saved);
      assert.deepEqual(await detail(), saved);
      assert.equal((await request("/source/history")).items.length, 1);
      assert.equal(selections, 1);
      const reopened = await host(root, async () => {
        selections++;
        return parent;
      });
      t.after(reopened.close);
      assert.deepEqual((await reopened.request("/source/history", { id })).recovery, saved);
      assert.deepEqual(await reopened.request(route, review), saved);
      assert.equal(selections, 1);
      assert.deepEqual(files(root), current);
    },
  );
test(
  "recovery refuses stale plans, replaced reviews, nested destinations and changed backups",
  { timeout: 150000 },
  async (t) => {
    const { root, parent, id, current } = setup(t);
    const extra = path.join(root, "note.md");
    let choose = async () => null;
    const app = await host(root, () => choose());
    t.after(app.close);
    const review = () => app.request(route, { id, action: "review" });
    const send = (attempt, expected = 200) =>
      app.request(route, { id, attempt, action: "publish" }, expected);
    const a = await review();
    assert.equal((await app.request(route, { action: "cancel", id, attempt: a.attempt })).state, "cancelled");
    await send(a.attempt, 422);
    assert.equal((await send((await review()).attempt)).state, "cancelled");
    choose = async () => root;
    assert.equal((await send((await review()).attempt)).state, "rejected");
    const b = await review();
    choose = async () => {
      fs.writeFileSync(extra, "late change");
      return parent;
    };
    const stale = await send(b.attempt);
    assert.equal(stale.state, "rejected");
    assert.equal(fs.readFileSync(extra, "utf8"), "late change");
    assert.equal(
      fs.readdirSync(parent).some((f) => f.startsWith("Kimepop-")),
      false,
    );
    fs.unlinkSync(extra);
    assert.deepEqual(files(root), current);
    const c = await review();
    const manifest = path.join(root, ".kimepop", ".gui-backups", id, "added.json");
    fs.appendFileSync(manifest, "\n");
    choose = async () => {
      throw Error("must not open a picker");
    };
    assert.equal((await send(c.attempt)).state, "rejected");
    await app.request(route, { id, action: "review" }, 422);
    assert.deepEqual(files(root), current);
    const headless = await host(root);
    t.after(headless.close);
    await headless.request(route, { id, action: "review" }, 403);
  },
);
test(
  "a lost filesystem result can be verified after restart without a second publication",
  { timeout: 150000 },
  async (t) => {
    const { root, parent, id, original } = setup(t);
    const app = await host(root, async () => parent);
    t.after(app.close);
    const plan = await app.request(route, { id, action: "review" });
    const { attempt } = plan;
    const target = path.join(parent, "Kimepop-" + attempt, "source");
    const rename = fs.renameSync;
    let lost = false,
      result;
    try {
      fs.renameSync = (a, b) => {
        rename(a, b);
        if (b === target) {
          lost = true;
          throw Error("simulated lost rename reply");
        }
      };
      result = await app.request(route, { id, action: "publish", attempt });
    } finally {
      fs.renameSync = rename;
    }
    assert.ok(lost);
    assert.equal(result.state, "unknown");
    const old = files(target);
    assert.deepEqual(old, original);
    let n = 0;
    const second = await host(root, async () => {
      n++;
      return parent;
    });
    t.after(second.close);
    const status = async () => (await second.request("/source/history", { id })).recovery;
    assert.equal((await status()).state, "unknown");
    assert.equal((await second.request(route, { id, action: "publish", attempt })).state, "unknown");
    assert.equal(n, 0);
    const verify = { id, attempt, action: "verify" };
    const injected = path.join(target, ".env");
    fs.writeFileSync(injected, "test");
    const mismatch = await second.request(route, verify);
    assert.equal(mismatch.state, "unknown");
    assert.equal(mismatch.verification, "mismatch");
    fs.unlinkSync(injected);
    assert.equal((await second.request(route, verify)).state, "copied");
    assert.equal((await status()).state, "copied");
    assert.equal(n, 2);
    const storage = process.env.KIMEPOP_GUI_HOME;
    const receipt = fs.readdirSync(storage, { recursive: true }).find(file =>
      file.includes("source-recovery-") && file.endsWith(id + path.sep + "copied"));
    assert.ok(receipt);
    const copyReceipt = path.join(storage, receipt);
    assert.doesNotMatch(fs.readFileSync(copyReceipt, "utf8"), /src\/|[\\/]|field-review|\.env/);
    assert.equal(fs.statSync(copyReceipt).mode & 0o077, 0);
    fs.writeFileSync(copyReceipt, "{}");
    assert.equal((await status()).state, "unavailable");
    await second.request(route, { id, action: "review" }, 422);
    assert.equal(n, 2);
    assert.deepEqual(files(target), old);
    assert.equal(fs.readdirSync(parent).filter((f) => f.startsWith("Kimepop-")).length, 1);
  },
);
