const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { fixture } = require("./fixtures/database-review.cjs");
const { host, privateHome, interrupt } = require("./fixtures/source-history.cjs");
const setup = require("./workspace-fixture.cjs");
const files = require("../gui/project").sourceFiles;
const endpoint = "/source/history";

function checkPublic(result) {
  assert.doesNotMatch(
    JSON.stringify(result),
    /crmSurvey|private-user|sourceFile|module\.exports|\.json|\.spec|[a-f0-9]{64}|[\/\\]/,
  );
}

// Rehearse the documented manual fallback against a separate synthetic
// checkout. Exclude uncommitted staging files, even after a process exit.
function rehearseCopy(root, id, before) {
  const dir = path.join(path.dirname(root), "restored", path.basename(root));
  fs.cpSync(root, dir, { recursive: true, filter: (p) => path.basename(p) !== ".gui-backups" });
  const originals = path.join(root, ".kimepop/.gui-backups", id);
  const additions = JSON.parse(fs.readFileSync(path.join(originals, "added.json")));
  for (const rel of additions) {
    assert.ok(
      typeof rel === "string" &&
        !path.isAbsolute(rel) &&
        rel.split(/[\\/]/).every((s) => s && s !== ".." && s !== ".") &&
        !before.has(rel),
    );
    const dest = path.join(dir, rel);
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
  }
  for (const [rel, entry] of files(originals)) {
    if (rel === "added.json" || rel.startsWith(".pending-")) continue;
    assert.deepEqual(before.get(rel), entry, rel);
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, entry.data);
    if (process.platform !== "win32") fs.chmodSync(file, entry.mode);
  }
  assert.deepEqual(files(dir), before, "All previous bytes and modes recovered in the copy");
  return dir;
}

for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"]) {
  test(
    runtime + " source history checks real originals, surviving edits and scope after reopening",
    async (t) => {
      const { root } = fixture(t, runtime, "index-pair", "sqlite");
      const stage = path.dirname(root);
      privateHome(t, stage);
      const app = await host(root);
      t.after(app.close);
      const { request } = app;
      await request(endpoint, {}, 403, "");
      assert.deepEqual(await request(endpoint), { items: [] });
      const planned = await app.plan();
      const id = planned.id;
      const saved = await request("/apply", { id });
      assert.equal(saved.state, "saved");
      assert.equal((await request("/apply", { id })).state, "saved");
      const list = await request(endpoint);
      checkPublic(list);
      assert.equal(list.items.length, 1, "a status lookup is never another save");
      const item = list.items[0];
      assert.equal(item.id, id);
      assert.equal(item.kind, "generate");
      assert.equal(item.state, "saved");
      assert.equal(item.add + item.update + item.remove, planned.files.length);
      for (const action of ["Add", "Update", "Remove"])
        assert.equal(item[action.toLowerCase()], planned.files.filter((f) => f.action === action).length);
      for (const bad of [
        { id: null },
        { id: [id] },
        { id: "../" + id },
        { id: randomUUID() },
        { id, root },
        { id, before: id },
        { before: "unknown" },
        { before: [id] },
        { resend: true },
      ])
        await request(endpoint, bad, 422);
      // An independent host in the original user's private directory can inspect
      // a past save. The old approval cannot authorize any new operation here.
      const reopened = await host(root);
      t.after(reopened.close);
      const detail = () => reopened.request(endpoint, { id });
      const checked = await detail();
      checkPublic(checked);
      assert.deepEqual(checked.item, item);
      assert.deepEqual(checked.source, { previous: 0, saved: planned.files.length, changed: 0 });
      assert.deepEqual(checked.backup, { verified: item.update + item.remove, manifest: true });
      await reopened.request("/apply", { id }, 422);
      await reopened.request("/apply/status", { id }, 422);
      await reopened.request(
        "/review",
        { task: "restore-source", receipt: id, revision: saved.revision },
        422,
      );
      const rel = planned.files.find((f) => f.path.includes("crmSurvey.spec.")).path;
      const original = path.join(root, saved.backup, rel);
      const current = path.join(root, rel);
      const updated = fs.readFileSync(current);
      const comparison = async () => {
        const { design, revision } = await reopened.request("/project");
        const rating = design.modules.find(m => m.name === "crmSurvey").fields.find(f => f.name === "rating");
        rating.options = { ...rating.options, max: 6 };
        const next = await reopened.request("/review",{design,revision,task:"generate"});
        return next.files.find(file => file.path === rel).baseline;
      };
      assert.deepEqual(await comparison(), {id, state:"unchanged"});
      fs.appendFileSync(current, "\n ");
      assert.deepEqual(await comparison(), {id, state:"diverged"});
      assert.equal((await detail()).source.changed, 1);
      fs.copyFileSync(original, current);
      assert.equal((await detail()).source.previous, 1);
      fs.writeFileSync(current, updated);
      const originals = fs.readFileSync(original);
      fs.appendFileSync(original, "private-user");
      assert.equal((await detail()).backup.verified, item.update + item.remove - 1);
      fs.writeFileSync(original, originals);
      const linked = path.join(stage, "link-to-original");
      fs.linkSync(original, linked);
      assert.equal((await detail()).backup.verified, item.update + item.remove - 1);
      fs.unlinkSync(linked);
      const manifest = path.join(root, saved.backup, "added.json");
      fs.writeFileSync(manifest, '["private-user"]');
      const invalid = await detail();
      checkPublic(invalid);
      assert.equal(invalid.backup.manifest, false);
      assert.deepEqual(fs.readFileSync(current), updated);
      const parent = process.env.KIMEPOP_GUI_HOME;
      process.env.KIMEPOP_GUI_HOME = path.join(stage, "other-user");
      const other = await host(root);
      t.after(other.close);
      assert.deepEqual(await other.request(endpoint), { items: [] });
      await other.request(endpoint, { id }, 422);
      process.env.KIMEPOP_GUI_HOME = parent;
      const moved = path.join(stage, "original");
      fs.renameSync(root, moved);
      fs.cpSync(moved, root, { recursive: true });
      await request(endpoint, {}, 422);
      await app.open();
      assert.deepEqual(
        await request(endpoint),
        { items: [] },
        "a replacement at the same path starts separately",
      );
      await request(endpoint, { id }, 422);
    },
  );

  test(
    runtime + " a stopped host leaves an unconfirmed source save with a verifiable partial publication",
    async (t) => {
      const { root } = fixture(t, runtime, "index-pair", "sqlite");
      privateHome(t, path.dirname(root));
      const before = files(root);
      const { id, total } = interrupt(root);
      const prior = files(root);
      const app = await host(root);
      t.after(app.close);
      const result = await app.request(endpoint, { id });
      checkPublic(result);
      assert.equal(result.item.state, "unconfirmed");
      assert.deepEqual(result.source, { saved: 1, previous: total - 1, changed: 0 });
      assert.equal(result.backup.verified, result.item.update + result.item.remove);
      assert.equal(result.backup.manifest, true);
      assert.ok(result.backup.verified > 0);
      assert.equal((await app.request(endpoint)).items.length, 1);
      await app.request("/apply", { id }, 422);
      await app.request("/apply/status", { id }, 422);
      const mixed = await app.request("/project");
      const field = mixed.design.modules.find(m => m.name === "crmSurvey").fields.find(f => f.name === "rating");
      field.options = { ...field.options, max: 6 };
      await app.request("/review", { task: "generate", revision: mixed.revision, design: mixed.design }, 422);
      assert.deepEqual(files(root),prior,"no new change may be staged on a mixed publication");
      const destination = path.join(path.dirname(root), "safe-copy");
      const cli = (...args) => require("node:child_process").execFileSync(process.execPath,
        [require.resolve("../bin/cli"), ...args], {cwd:root, stdio:"pipe",encoding:"utf8"});
      assert.equal(JSON.parse(cli("source-history")).items[0].id,id);
      const recover = (dir = destination) => cli("recover-source", id, dir);
      assert.throws(() => recover(path.join(root, "nested")));
      assert.throws(() => cli("recover-source", randomUUID(), destination));
      assert.equal(fs.existsSync(destination), false);
      const receipt = JSON.parse(recover());
      assert.equal(receipt.id, id);
      assert.equal(receipt.files, before.size);
      assert.deepEqual(files(destination), before);
      assert.throws(() => recover());
      assert.ok(!fs.existsSync(path.join(destination, ".kimepop", ".gui-backups")));
      const manifest = path.join(root,".kimepop",".gui-backups",id,"added.json");
      const saved = fs.readFileSync(manifest);
      fs.appendFileSync(manifest," ");
      const other = destination + "-again";
      assert.throws(() => recover(other));
      assert.ok(!fs.existsSync(other));
      fs.writeFileSync(manifest,saved);
      const spec = [...before.keys()].find(rel => /crmsurvey\.spec\.(js|json)$/i.test(rel));
      assert.ok(spec, "generated service has a survey declaration");
      const declaration = path.join(root,spec);
      const current = fs.readFileSync(declaration);
      fs.appendFileSync(declaration,"// local edit");
      assert.throws(() => recover(other),/reviewed file was edited/);
      assert.ok(!fs.existsSync(other));
      fs.unlinkSync(declaration);
      assert.equal(JSON.parse(recover(other)).id,id);
      assert.deepEqual(files(other),before);
      const verified = await host(other);
      t.after(verified.close);
      assert.equal((await verified.request("/project")).design.runtime,runtime);
      fs.writeFileSync(declaration,current,{mode:prior.get(spec).mode});
      const copy = await host(rehearseCopy(root, id, before));
      t.after(copy.close);
      assert.equal((await copy.request("/project")).design.runtime, runtime);
      assert.deepEqual(await copy.request(endpoint), { items: [] });
      assert.deepEqual(files(root), prior, "inspecting never resumes or reverses a source save");
      t.diagnostic(
        runtime + " · " + before.size + " files checked after interrupted source recovery in a separate copy",
      );
    },
  );
}

test("Node history preserves a reviewed IAM upgrade and rejects an edited identity adapter", async (t) => {
  const { execFileSync } = require("node:child_process");
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-history-iam-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  privateHome(t, dir);
  const root = path.join(dir, "sample");
  execFileSync(
    process.execPath,
    [require.resolve("../bin/cli"), "create-project", "sample", "--db", "sqlite"],
    {
      cwd: dir,
      stdio: "pipe",
    },
  );
  const app = await host(root);
  t.after(app.close);
  const { request } = app;
  async function review(task, code = 200) {
    const { revision, design } = await request("/project");
    return request("/review", { revision, design, task }, code);
  }
  const initial = await review("add-iam");
  assert.equal((await request("/apply", { id: initial.id })).state, "saved");
  const rel = "src/core/iam/tokens.js";
  const file = path.join(root, rel);
  const current = fs.readFileSync(file, "utf8");
  const prior = fs.readFileSync(path.join(__dirname, "fixtures/project-3.2.0", rel), "utf8");
  const authored = prior + "\n// Maintained locally\n";
  fs.writeFileSync(file, authored);
  await review("upgrade-iam", 422);
  assert.equal(fs.readFileSync(file, "utf8"), authored);
  assert.deepEqual(
    (await request(endpoint)).items.map((r) => r.kind),
    ["add-iam"],
  );
  fs.writeFileSync(file, prior);
  const upgrade = await review("upgrade-iam");
  assert.ok(upgrade.files.some((item) => item.path === rel));
  assert.equal(fs.readFileSync(file, "utf8"), prior);
  assert.equal((await request("/apply", { id: upgrade.id })).state, "saved");
  assert.equal(fs.readFileSync(file, "utf8"), current);
  const saved = await request(endpoint, { id: upgrade.id });
  checkPublic(saved);
  assert.equal(saved.item.kind, "upgrade-iam");
  assert.equal(saved.source.saved, upgrade.files.length);
  assert.deepEqual(saved.backup, { verified: saved.item.update + saved.item.remove, manifest: true });
  assert.equal(fs.readFileSync(path.join(root, ".kimepop/.gui-backups", upgrade.id, rel), "utf8"), prior);
});

test("workspace history cannot authorize or inspect member and sibling history", async (t) => {
  const { root, request, read, review, apply } = await setup(t, "node");
  privateHome(t, path.dirname(root));
  const view = await read();
  const open = async (name) => (await request("/service", { revision: view.revision, name })).session;
  const a = await open("catalog");
  const b = await open("vendors");
  const { design, revision } = await request("/project", {}, 200, a);
  design.modules[0].fields.push({ name: "stock", type: "integer", required: false, array: false, arg: "" });
  const plan = await request("/review", { design, revision }, 200, a);
  await request("/apply", { id: plan.id }, 200, a);
  assert.equal((await request(endpoint, {}, 200, a)).items[0].id, plan.id);
  for (const token of [undefined, b]) {
    assert.deepEqual(await request(endpoint, {}, 200, token), { items: [] });
    await request(endpoint, { id: plan.id }, 422, token);
  }
  const spec = path.join(root, "services/vendors/src/modules/supplier/supplier.spec.js");
  fs.writeFileSync(
    spec,
    fs.readFileSync(spec, "utf8").replace(/"fields":\s*\{/, '"fields":{"code":{"type":"integer"},'),
  );
  const batch = await review(await read(), { operation: "regenerate", selection: ["vendors"] });
  await apply(batch);
  const workspace = await request(endpoint, { id: batch.id });
  checkPublic(workspace);
  assert.equal(workspace.item.kind, "regenerate");
  assert.equal(workspace.source.saved, batch.files.length);
  await request(endpoint, { id: batch.id }, 422, a);
  await request(endpoint, { id: batch.id }, 422, b);
});

test("a confirmed rollback stays rejected and a blocked history write never publishes source", async (t) => {
  const { root } = fixture(t, "node", "index-pair", "sqlite");
  privateHome(t, path.dirname(root));
  const app = await host(root);
  t.after(app.close);
  const prior = files(root);
  const { id } = await app.plan();
  const publish = fs.linkSync;
  let calls = 0;
  const failure = t.mock.method(fs, "linkSync", function (from, to) {
    if (to.startsWith(fs.realpathSync(root) + path.sep) && ++calls === 2) throw Error("test interruption");
    return publish(from, to);
  });
  try {
    await app.request("/apply", { id }, 422);
  } finally {
    failure.mock.restore();
  }
  assert.equal(calls, 2);
  assert.deepEqual(files(root), prior);
  const outcome = await app.request("/apply/status", { id });
  assert.equal(outcome.state, "rejected");
  assert.equal(outcome.draft.name, "field-review", "leave existing rejected draft recovery intact");
  const result = await app.request(endpoint, { id });
  assert.equal(result.item.state, "rejected");
  assert.equal(result.source.saved, 0);
  assert.equal(result.source.changed, 0);
  assert.equal(result.source.previous, result.item.update + result.item.add + result.item.remove);
  const next = await app.plan();
  const home = process.env.KIMEPOP_GUI_HOME;
  const folder = fs
    .readdirSync(home, { recursive: true })
    .find((n) => path.basename(n).startsWith("source-history-"));
  assert.ok(folder);
  const dir = path.join(home, folder);
  fs.renameSync(dir, dir + ".kept");
  fs.writeFileSync(dir, "private-user");
  await app.request(endpoint, {}, 422);
  await app.request("/apply", { id: next.id }, 422);
  const rejected = await app.request("/apply/status", { id: next.id });
  assert.equal(rejected.state, "rejected");
  assert.match(rejected.message, /private|history/i);
  assert.deepEqual(files(root), prior);
  fs.unlinkSync(dir);
  fs.renameSync(dir + ".kept", dir);
  const accepted = await app.plan();
  assert.equal((await app.request("/apply", { id: accepted.id })).state, "saved");
  assert.deepEqual(
    (await app.request(endpoint)).items.map((r) => r.id),
    [accepted.id, id],
  );
});

test("private source fingerprints are bounded, paged by ID and never become browser paths", async (t) => {
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-log-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  privateHome(t, root);
  const dir = path.join(root, "service");
  fs.mkdirSync(dir);
  const history = require("../gui/source-history")(dir);
  const add = {
    rel: "private-user/file.secret",
    next: { data: Buffer.from("private-user payload"), mode: 0o600 },
  };
  const ids = Array.from({ length: 27 }, () => randomUUID());
  ids.forEach((id) => history.begin(id, "generate", [add])());
  const seen = new Set(),
    first = history.read({});
  assert.ok(first.before);
  let page = first;
  while (page) {
    checkPublic(page);
    assert.ok(page.items.length <= 12);
    for (const item of page.items) {
      assert.ok(!seen.has(item.id));
      seen.add(item.id);
    }
    page = page.before ? history.read({ before: page.before }) : undefined;
  }
  assert.deepEqual(seen, new Set(ids));
  const base = process.env.KIMEPOP_GUI_HOME;
  const records = fs.readdirSync(base, { recursive: true }).filter((s) => s.endsWith(".saved"));
  assert.equal(records.length, ids.length);
  const file = path.join(
    base,
    records.find((f) => f.includes(first.items[0].id)),
  );
  const bytes = fs.readFileSync(file);
  assert.doesNotMatch(bytes.toString(), /private-user|file.secret|service[\\/]/);
  fs.appendFileSync(file, "private-user payload");
  assert.throws(() => history.read({ id: first.items[0].id }), /history/i);
  fs.writeFileSync(file, bytes);
  const external = path.join(root, "external");
  fs.renameSync(file, external);
  fs.symlinkSync(external, file);
  assert.throws(() => history.read({}), /history/i);
});

test("read-only history never initializes storage inside the selected source folder", (t) => {
  const stage = fs.realpathSync(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-log-root-")));
  t.after(() => fs.rmSync(stage, { recursive: true, force: true }));
  const root = path.join(stage, "selected");
  fs.mkdirSync(root);
  privateHome(t, root);
  const history = require("../gui/source-history")(root);
  assert.throws(() => history.read({}), /history/i);
  assert.deepEqual(fs.readdirSync(root), [], "A read never adds directories to the checkout");
});

test("a private source journal rejects a replaced folder before a delayed publication", (t) => {
  const stage = fs.realpathSync(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-log-root-")));
  t.after(() => fs.rmSync(stage, { recursive: true, force: true }));
  const root = path.join(stage, "selected");
  fs.mkdirSync(root);
  privateHome(t, stage);
  const history = require("../gui/source-history")(root);
  const change = { rel: "entry.js", next: { data: Buffer.from("original"), mode: 0o600 } };
  history.begin(randomUUID(), "generate", [change])();
  fs.renameSync(root, path.join(stage, "prior"));
  fs.mkdirSync(root);
  assert.throws(() => history.begin(randomUUID(), "generate", [change]), /history/i);
  assert.throws(() => history.read({}), /history/i);
  assert.deepEqual(require("../gui/source-history")(root).read({}), { items: [] });
});
