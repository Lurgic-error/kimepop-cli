const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const project = require("../gui/project");
const receipts = require("../gui/source-receipts");
const { fixture } = require("./fixtures/database-review.cjs");

function privateHome(t, root) {
  const previous = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
  t.after(() => {
    if (previous === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = previous;
  });
}

// Compare all bytes independently, including files intentionally outside source generation.
function tree(root) {
  const values = {};
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (entry.isDirectory() || rel.startsWith(".kimepop/.gui-backups/")) continue;
    assert.ok(entry.isFile());
    const { mode, uid, gid } = fs.statSync(file);
    values[rel] = [mode, uid, gid, createHash("sha256").update(fs.readFileSync(file)).digest("hex")];
  }
  return values;
}

test("only ordinary field and index changes are eligible for direct source recovery", () => {
  const file = "internal/modules/scale/scale.spec.json";
  const entry = (spec) => ({ mode: 0o644, data: Buffer.from(JSON.stringify(spec)) });
  const baseline = { name: "scale", fields: { mark: { type: "integer" } } };
  const eligible = (spec) => require("../gui/source-recovery").eligible([
    { rel: file, old: entry(baseline), next: entry(spec) },
  ]);
  assert.equal(eligible({ ...baseline, fields: { mark: { type: "integer", index: true } } }), true);
  for (const extra of [
    { fields: { mark: { type: "sequence", numbering: { gapless: true } } } },
    { fields: { mark: { type: "object", properties: { flag: { type: "secret" } } } } },
    { fields: { mark: { type: "string", inputOnly: true } } },
    { fields: { mark: { type: "integer", immutable: true } } },
    { permissions: { read: "scale:read" } }, { workflowPolicy: { version: 2 } },
    { recordScope: "team" }, { auditTrail: true }, { domain: "iam" }, { actions: ["list"] },
    { schedule: { version: 1 } }, { accessRules: [] }, { release: {} }, { customActions: {} },
  ]) {
    assert.equal(eligible({ ...baseline, ...extra }), false, Object.keys(extra).join());
  }
});

for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"]) {
  test(runtime + " source recovery verifies the last save, exact files and original backup across two generations", async (t) => {
    const { root, run, cli } = fixture(t, runtime, "index-pair");
    privateHome(t, root);
    const go = runtime === "go";
    const guide = "docs/_generated/" + (go ? "GUI" : "KIMEPOP") + ".md";
    const folder = (go ? "internal" : "src") + "/modules/crmSurvey/";
    const spec = folder + "crmSurvey.spec." + (go ? "json" : "js");
    const extension = path.join(root, folder, go ? "hooks.go" : "use-cases/createCrmSurvey.js");
    const marker = "Local scoring policy " + randomUUID();
    fs.appendFileSync(extension, "\n// " + marker + "\n");
    fs.unlinkSync(path.join(root, guide));
    fs.writeFileSync(path.join(root, ".env"), "FIXTURE_SCOPE=local\n", { mode: 0o600 });
    const original = tree(root);
    const current = project(root, cli);
    t.after(() => current.console.close());
    const session = receipts(current);
    const { design, revision } = current.read();
    const rating = design.modules.find((m) => m.name === "crmSurvey").fields.find((f) => f.name === "rating");
    rating.options = { ...rating.options, index: true };
    const first = await session.review({ design, revision });
    assert.ok(first.files.some((f) => f.path === spec && f.action === "Update"));
    assert.ok(first.files.some((f) => f.path === guide && f.action === "Add"));
    const saved = session.apply(first.id);
    assert.equal(saved.state, "saved");
    const generated = tree(root);
    assert.notDeepEqual(generated[spec], original[spec]);
    assert.ok(generated[guide]);
    for (let i = 0; i < 2; i++) {
      run(["generate"]);
      assert.deepEqual(tree(root), generated);
    }
    const expected = { receipt: first.id, previous: revision, count: first.files.length };
    assert.deepEqual(saved.sourceUndo, expected);
    assert.deepEqual(current.read().sourceUndo, expected);
    assert.deepEqual(session.status(first.id).sourceUndo, expected);
    const request = { task: "restore-source", revision: saved.revision, receipt: first.id };
    const outsider = project(root, cli);
    t.after(() => outsider.console.close());
    assert.equal(outsider.read().sourceUndo, undefined);
    await assert.rejects(receipts(outsider).review(request), /latest|session/i);
    for (const bad of [
      { receipt: randomUUID() }, { receipt: null }, { receipt: [first.id] },
      { receipt: "../" + first.id }, { revision }, { design }, { files: [] }, { task: "generate" },
    ]) await assert.rejects(session.review({ ...request, ...bad }));
    const stage = () => session.review(request);
    const lock = path.join(current.console.directory(), "operations.lock");
    const underLoad = await stage();
    require("../gui/operation-worker").takeLock(lock, randomUUID());
    assert.throws(() => session.apply(underLoad.id), /managed server/i);
    assert.equal(session.status(underLoad.id).state, "rejected");
    await assert.rejects(stage(), /managed server/i);
    fs.unlinkSync(lock);
    const preview = await stage();
    assert.deepEqual(preview.restore, expected);
    assert.doesNotMatch(JSON.stringify(preview), new RegExp(marker));
    assert.equal(preview.files.length, first.files.length);
    assert.ok(preview.files.some((f) => f.path === spec && f.diff && f.effect === "requested"));
    assert.ok(preview.files.some((f) => f.path === guide && f.action === "Remove"));
    assert.deepEqual(tree(root), generated);
    assert.equal(session.cancel(preview.id).state, "rejected");
    assert.throws(() => session.apply(preview.id), /cancel/i);
    const backup = path.join(root, saved.backup);
    const index = path.join(backup, "added.json");
    const originalSpec = path.join(backup, spec);
    const manifest = fs.readFileSync(index);
    const backed = fs.readFileSync(originalSpec);
    assert.equal(createHash("sha256").update(backed).digest("hex"), original[spec][3]);
    fs.writeFileSync(index, '["unexpected"]');
    await assert.rejects(stage(), /backup/i);
    fs.writeFileSync(index, manifest);
    const swapped = path.join(backup, "stored-spec");
    fs.renameSync(originalSpec, swapped);
    fs.symlinkSync(swapped, originalSpec);
    await assert.rejects(stage(), /backup/i);
    fs.unlinkSync(originalSpec);
    fs.renameSync(swapped, originalSpec);
    const linked = path.join(path.dirname(root), "copy");
    fs.linkSync(originalSpec, linked);
    await assert.rejects(stage(), /backup/i);
    fs.unlinkSync(linked);
    const overwrite = await stage();
    fs.writeFileSync(originalSpec, Buffer.alloc(backed.length));
    assert.throws(() => session.apply(overwrite.id), /backup/i);
    assert.equal(session.status(overwrite.id).state, "rejected");
    fs.writeFileSync(originalSpec, backed);
    assert.deepEqual(tree(root), generated);
    const conflict = await stage();
    const old = fs.readFileSync(extension);
    fs.appendFileSync(extension, "// Concurrent edit\n");
    assert.equal(current.read().sourceUndo, undefined);
    assert.throws(() => session.apply(conflict.id), /changed/i);
    assert.equal(session.status(conflict.id).state, "rejected");
    assert.match(fs.readFileSync(extension, "utf8"), /Concurrent edit/);
    fs.writeFileSync(extension, old);
    const blocked = await stage();
    const reserved = path.join(root, ".kimepop/.gui-backups", blocked.id);
    fs.mkdirSync(reserved);
    assert.throws(() => session.apply(blocked.id), /did not change/i);
    assert.equal(session.status(blocked.id).state, "rejected");
    assert.deepEqual(tree(root), generated);
    const approved = await stage();
    const restored = session.apply(approved.id);
    assert.equal(restored.state, "saved");
    assert.equal(restored.restored, true);
    assert.equal(session.status(approved.id).restored, true);
    assert.equal(restored.revision, revision);
    assert.equal(restored.sourceUndo, undefined);
    assert.equal(session.status(first.id).state, "newer");
    assert.equal(session.apply(approved.id).revision, revision);
    assert.deepEqual(tree(root), original);
    assert.deepEqual(fs.readFileSync(originalSpec), backed);
    assert.notEqual(restored.backup, saved.backup);
    assert.equal(tree(path.join(root, restored.backup))[guide][3], generated[guide][3]);
    assert.equal(outsider.read().revision, revision);
    await assert.rejects(stage());
    t.diagnostic(runtime + " verified " + Object.keys(original).length + " source and fixture files and " +
      first.files.length + " reviewed changes, including the added guide");
  });

  test(runtime + " a later save supersedes its predecessor and restores removed module files", async (t) => {
    const { root, cli } = fixture(t, runtime, "index-pair");
    privateHome(t, root);
    const current = project(root, cli);
    t.after(() => current.console.close());
    const session = receipts(current);
    const first = current.read();
    const survey = first.design.modules.find((m) => m.name === "crmSurvey");
    survey.fields.push({ name: "reviewed", type: "boolean", arg: "", array: false, required: false });
    const review = await session.review({ revision: first.revision, design: first.design });
    const latest = session.apply(review.id);
    const changed = tree(root);
    const without = structuredClone(latest.design);
    without.modules = without.modules.filter((m) => m.name !== "crmSurvey");
    const removal = await session.review({ revision: latest.revision, design: without });
    const removed = removal.files.filter((f) => f.action === "Remove");
    assert.ok(removed.length);
    const after = session.apply(removal.id);
    assert.equal(after.sourceUndo.receipt, removal.id);
    const request = { task: "restore-source", receipt: review.id, revision: after.revision };
    await assert.rejects(session.review(request), /latest|session/i);
    const restore = await session.review({ ...request, receipt: removal.id });
    assert.deepEqual(restore.files.filter((f) => f.action === "Add").map((f) => f.path).sort(),
      removed.map((f) => f.path).sort());
    const result = session.apply(restore.id);
    assert.equal(result.revision, latest.revision);
    assert.equal(result.sourceUndo, undefined);
    assert.deepEqual(tree(root), changed);
    await assert.rejects(session.review({ ...request, revision: latest.revision }), /latest|session/i);
    t.diagnostic(runtime + " verified " + removed.length + " removed files restored");
  });

  test(runtime + " a guided restore cannot remove a newly protected field", async (t) => {
    const { root, cli } = fixture(t, runtime, "index-pair");
    privateHome(t, root);
    const current = project(root, cli);
    t.after(() => current.console.close());
    const session = receipts(current);
    const first = current.read();
    const design = structuredClone(first.design);
    design.modules.find((m) => m.name === "crmSurvey").fields.push({
      name: "confidentialNote", type: "encrypted", arg: "", array: false, required: false,
    });
    const review = await session.review({ revision: first.revision, design });
    assert.ok(review.files.length);
    const saved = session.apply(review.id);
    assert.equal(saved.state, "saved");
    const regular = { revision: saved.revision, design: first.design };
    await assert.rejects(session.review(regular), /protected field/i);
    assert.equal(saved.sourceUndo, undefined);
    assert.equal(current.read().sourceUndo, undefined);
    assert.ok(fs.existsSync(path.join(root, saved.backup, "added.json")));
    await assert.rejects(session.review({ task: "restore-source", revision: saved.revision, receipt: review.id }));
    assert.equal(current.read().revision, saved.revision);
  });
}
