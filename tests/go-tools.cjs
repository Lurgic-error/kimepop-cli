const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const project = require("../gui/project");
const { fixture } = require("./fixtures/module-regeneration.cjs");
const enabled = { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 160000 };
const report = "/source/upgrade-report";
const task = "docs";
const metadata = ".kimepop/state.json";
const markdown = "docs/API.md";
const api = "internal/modules/openapi.json";

async function duplicate(host, route, revision, request = {}) {
  const response = await fetch(host.origin + route, {
    method: "POST",
    body: JSON.stringify({ ...request, revision }).replace(
      '"revision":',
      '"revi\\u0073ion":"ignored","revision":',
    ),
    headers: { origin: host.origin, "Content-Type": "application/json", "x-kimepop-session": host.session },
  });
  assert.equal(response.status, 400);
}

test(
  "The Go upgrade report matches the installed read-only CLI and preserves the pending source review",
  enabled,
  async (t) => {
    const f = fixture(t, true);
    f.change("product");
    const host = await f.launch();
    const { request } = host;
    const before = project.sourceFiles(f.root);
    const { revision } = await request("/project");
    const plan = await request("/review", { revision, task: "fmt" });
    const expected = JSON.parse(
      execFileSync(process.env.KIMEPOP_GUI_TEST_GO, ["upgrade", "--report"], { cwd: f.root }),
    );
    await request(report, { revision }, 403, "");
    const result = await request(report, { revision });
    assert.deepEqual(result, { revision, ...expected });
    assert.ok(result.authored.includes(f.authored) && result.changes.includes("would update docs/API.md"));
    assert.equal(result.id, undefined);
    assert.deepEqual(project.sourceFiles(f.root), before);
    assert.ok(plan.id);
    assert.equal((await request("/apply/status", { id: plan.id })).state, "ready");
    for (const envelope of [
      {},
      { revision, design: {} },
      { revision, task: "upgrade" },
      { revision, force: true },
      { revision: "wrong" },
    ])
      await request(report, envelope, 422);
    await duplicate(host, report, revision);
    f.change("supplier");
    await request(report, { revision }, 422);
    const stateFile = path.join(f.root, metadata);
    const bad = JSON.parse(fs.readFileSync(stateFile));
    bad.authored["../outside.go"] = "0".repeat(64);
    fs.writeFileSync(stateFile, JSON.stringify(bad));
    await request(report, { revision: (await request("/project")).revision }, 422);
  },
);

test(
  "Go docs review changes only the saved reference outputs and ownership, backs them up and restores exact bytes",
  enabled,
  async (t) => {
    const f = fixture(t, true);
    f.change("product");
    fs.chmodSync(path.join(f.root, markdown), 0o640);
    const before = project.sourceFiles(f.root);
    const host = await f.launch();
    const { request } = host;
    const { revision } = await request("/project");
    const payload = { task, revision };
    await request("/review", payload, 403, "");
    await duplicate(host, "/review", revision, { task });
    for (const extra of [{ force: true }, { module: "product" }, { root: f.root }, { design: {} }])
      await request("/review", { ...payload, ...extra }, 422);
    const plan = await request("/review", payload);
    const paths = [metadata, markdown, api].sort();
    assert.deepEqual(plan.files.map((f) => f.path).sort(), paths);
    assert.ok(plan.files.every((f) => f.action === "Update" && !f.diff));
    assert.equal(plan.specifications, task);
    assert.equal(plan.recoverable, true);
    assert.deepEqual(project.sourceFiles(f.root), before);
    const saved = await request("/apply", { id: plan.id });
    assert.equal(saved.state, "saved");
    assert.equal(saved.sourceUndo?.receipt, plan.id);
    assert.equal((await request("/apply/status", { id: plan.id })).state, "saved");
    assert.equal((await request("/apply", { id: plan.id })).revision, saved.revision);
    const after = project.sourceFiles(f.root);
    for (const [rel, file] of before) {
      if (!paths.includes(rel)) assert.deepEqual(after.get(rel), file);
      else {
        assert.equal(after.get(rel).mode, file.mode);
        assert.deepEqual(fs.readFileSync(path.join(f.root, saved.backup, rel)), file.data);
      }
    }
    assert.ok(after.get(markdown).data.includes("memo"));
    assert.ok(after.get(api).data.includes("memo"));
    assert.deepEqual(
      (await request("/source/history")).items.map((r) => r.kind),
      [task],
    );
    assert.deepEqual((await request("/review", { task, revision: saved.revision })).files, []);
    f.run("docs");
    assert.deepEqual(project.sourceFiles(f.root), after);
    const undo = await request("/review", {
      task: "restore-source",
      receipt: plan.id,
      revision: saved.revision,
    });
    assert.equal(undo.files.length, paths.length);
    await request("/apply", { id: undo.id });
    assert.deepEqual(project.sourceFiles(f.root), before);
  },
);

test("Go docs denies stale saves, altered or unverified artifacts and untrusted CLIs", enabled, async (t) => {
  const f = fixture(t, true);
  const { request } = await f.launch();
  const review = async (expected = 200) =>
    request("/review", { task, revision: (await request("/project")).revision }, expected);
  const file = path.join(f.root, markdown);
  fs.unlinkSync(file);
  const plan = await review();
  assert.ok(plan.files.some((item) => item.path === markdown && item.action === "Add"));
  fs.writeFileSync(file, "# Keep this manually edited file");
  const edited = project.sourceFiles(f.root);
  await request("/apply", { id: plan.id }, 422);
  assert.equal((await request("/apply/status", { id: plan.id })).state, "rejected");
  await review(422);
  assert.deepEqual(project.sourceFiles(f.root), edited);
  const state = path.join(f.root, metadata);
  const old = JSON.parse(fs.readFileSync(state));
  delete old.documentation;
  fs.writeFileSync(state, JSON.stringify(old));
  await review(422);
  const { revision } = await request("/project");
  await assert.rejects(
    project(f.root, [file]).reviewSpecifications(revision, task),
    /trusted Go CLI outside/,
  );
});

test("Go source tools refuse Node projects without affecting their sources", enabled, async (t) => {
  const f = fixture(t, false);
  const before = project.sourceFiles(f.root);
  const { request } = await f.launch();
  const { revision } = await request("/project");
  await request(report, { revision }, 422);
  await request("/review", { task, revision }, 422);
  assert.deepEqual(project.sourceFiles(f.root), before);
});
