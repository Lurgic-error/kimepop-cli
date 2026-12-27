const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const upgrade = require("../commands/upgrade");
const doctor = require("../commands/doctor");

async function quietlyIn(dir, fn) {
  const cwd = process.cwd(); const log = console.log;
  process.chdir(dir); console.log = () => {};
  try { return await fn(); } finally { console.log = log; process.chdir(cwd); }
}

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd }).toString();

/**
 * Removes a temporary directory when the test ends. Retried: a process that
 * is still writing into it makes the delete fail with ENOTEMPTY, which
 * failed a CI run in this hook rather than in any assertion.
 */
function removeAfter(t, dir) {
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
}

/**
 * Makes `dir` a repository with everything in it committed, and git's
 * automatic maintenance off. `git commit` otherwise starts a detached
 * `git maintenance run --auto`, which can outlive a short test and write
 * into `.git` while the test is deleting it.
 */
function commitAll(dir, message) {
  git(dir, "init", "-q");
  git(dir, "config", "maintenance.auto", "false");
  git(dir, "config", "gc.auto", "0");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
}

function fixtureRepo(t, fixture = "project-3.0.0") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-upgrade-"));
  removeAfter(t, dir);
  fs.cpSync(path.join(__dirname, "fixtures", fixture), dir, { recursive: true });
  commitAll(dir, "fixture");
  return dir;
}

test("upgrade refuses a dirty working tree", async (t) => {
  const root = fixtureRepo(t);
  fs.writeFileSync(path.join(root, "scratch.txt"), "x");
  await assert.rejects(quietlyIn(root, () => upgrade({})), /uncommitted changes/);
});

/** A content hash of every file under root — gitignored ones and .git included — except node_modules. */
function treeHash(root) {
  const crypto = require("node:crypto");
  const hash = crypto.createHash("sha256");
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isSymbolicLink()) hash.update(`link ${rel} ${fs.readlinkSync(full)}\n`);
      else if (entry.isDirectory()) { hash.update(`dir ${rel}\n`); walk(full); }
      else hash.update(`file ${rel}\n`).update(fs.readFileSync(full));
    }
  };
  walk(root);
  return hash.digest("hex");
}

test("upgrade --dry-run writes nothing, not even to gitignored paths", async (t) => {
  const root = fixtureRepo(t);
  fs.appendFileSync(path.join(root, ".gitignore"), "\nlocal-notes/\n");
  git(root, "commit", "-qam", "ignore local notes");
  fs.mkdirSync(path.join(root, "local-notes"));
  fs.writeFileSync(path.join(root, "local-notes", "todo.txt"), "untracked and ignored");
  const before = treeHash(root);
  await quietlyIn(root, () => upgrade({ dryRun: true }));
  assert.equal(treeHash(root), before);
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: root }).toString(), "");
});

test("upgrading a 3.0.0 project yields a project doctor accepts", async (t) => {
  const root = fixtureRepo(t);
  let summary;
  await quietlyIn(root, async () => { summary = await upgrade({}); });
  assert.deepEqual(
    summary.results.filter((r) => r.id === "routes-actions").map((r) => [r.file, r.status]).sort(),
    [
      ["src/modules/project/milestone/routes/milestoneRoutes.js", "applied"],
      ["src/modules/project/routes/projectRoutes.js", "applied"],
    ]
  );

  const index = fs.readFileSync(path.join(root, "src/modules/project/index.js"), "utf8");
  assert.match(index, /routes\.use\(ownRoutes\)/);
  const subSpec = fs.readFileSync(path.join(root, "src/modules/project/milestone/milestone.spec.js"), "utf8");
  assert.match(subSpec, /"parent": true/);
  assert.ok(fs.existsSync(path.join(root, "src/modules/project/use-cases/changeProjectStatus.js")));
  assert.match(fs.readFileSync(path.join(root, "src/modules/project/use-cases/index.js"), "utf8"), /changeProjectStatus/);
  assert.ok(fs.existsSync(path.join(root, "AGENTS.md")));
  assert.ok(fs.existsSync(path.join(root, ".kimepop/state.json")));
  assert.match(fs.readFileSync(path.join(root, "src/app.js"), "utf8"), /./); // skeleton untouched but present

  // 3.0.0's project/milestone predates ref fields entirely — milestone's
  // parent field only becomes a checked ref (design §1) via
  // submodule-parent-field above, which is the first time project gains a
  // referencedBy entry and milestone gains a ref to check. That codemod runs
  // *before* `generate` in the upgrade pipeline, but nothing re-renders the
  // authored use cases of a project with no .kimepop/state.json (every
  // pre-3.1.0 project): the reference codemods are what wire them.
  assert.deepEqual(
    summary.results
      .filter((r) => r.id === "use-cases-resolve-references")
      .map((r) => [r.file, r.status])
      .sort(),
    [
      ["src/modules/project/milestone/use-cases/createMilestone.js", "applied"],
      ["src/modules/project/milestone/use-cases/createMilestones.js", "applied"],
      ["src/modules/project/milestone/use-cases/index.js", "applied"],
      ["src/modules/project/milestone/use-cases/updateMilestone.js", "applied"],
    ]
  );
  assert.deepEqual(
    summary.results
      .filter((r) => r.id === "use-cases-assert-not-referenced")
      .map((r) => [r.file, r.status])
      .sort(),
    [
      ["src/modules/project/use-cases/archiveProject.js", "applied"],
      ["src/modules/project/use-cases/deleteProject.js", "applied"],
      ["src/modules/project/use-cases/index.js", "applied"],
    ]
  );
  // The 3.1.0 parent check is gone, replaced by the reference it duplicated.
  const createMilestone = fs.readFileSync(path.join(root, "src/modules/project/milestone/use-cases/createMilestone.js"), "utf8");
  assert.doesNotMatch(createMilestone, /assertParentExists/);
  assert.match(createMilestone, /const copies = await resolveReferences\(\{ next: data \}\);/);

  let failure = null;
  const { output } = await capturedIn(root, async () => {
    await doctor({}).catch((error) => { failure = error; });
  });
  assert.equal(failure, null, output);
  assert.deepEqual(output.split("\n").filter((line) => line.includes("FAIL")), [], output);
});

test("upgrade leaves the app skeleton exactly as it was", async (t) => {
  const root = fixtureRepo(t);
  const app = fs.readFileSync(path.join(root, "src/app.js"), "utf8") + "\n// mine\n";
  fs.writeFileSync(path.join(root, "src/app.js"), app);
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "edit"], { cwd: root });
  await quietlyIn(root, () => upgrade({}));
  assert.equal(fs.readFileSync(path.join(root, "src/app.js"), "utf8"), app);
});

/* ---------- fixes: clean-tree scope, preview, failures, state ---------- */

const { hashContent } = require("../utils/state");

async function capturedIn(dir, fn) {
  const cwd = process.cwd(); const log = console.log; const lines = [];
  process.chdir(dir); console.log = (...a) => lines.push(a.join(" "));
  let error = null;
  try { await fn(); } catch (e) { error = e; } finally { console.log = log; process.chdir(cwd); }
  return { output: lines.join("\n"), error };
}

const previews = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("kimepop-preview-"));

function nestedRepo(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-upgrade-parent-"));
  removeAfter(t, parent);
  const root = path.join(parent, "server");
  fs.cpSync(path.join(__dirname, "fixtures/project-3.0.0"), root, { recursive: true });
  commitAll(parent, "parent");
  return { parent, root };
}

test("the clean-tree check ignores dirty files outside a nested project", async (t) => {
  const { parent, root } = nestedRepo(t);
  fs.writeFileSync(path.join(parent, "unrelated.txt"), "x");
  await quietlyIn(root, () => upgrade({}));
  assert.ok(fs.existsSync(path.join(root, ".kimepop/state.json")));
});

test("the clean-tree check refuses dirty files inside a nested project", async (t) => {
  const { root } = nestedRepo(t);
  fs.writeFileSync(path.join(root, "scratch.txt"), "x");
  await assert.rejects(quietlyIn(root, () => upgrade({})), /uncommitted changes/);
});

test("upgrade outside a git repository says so", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-upgrade-nogit-"));
  removeAfter(t, dir);
  fs.cpSync(path.join(__dirname, "fixtures/project-3.0.0"), dir, { recursive: true });
  // GIT_CEILING_DIRECTORIES keeps git from finding a repository above tmpdir.
  const ceiling = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = path.dirname(fs.realpathSync(dir));
  t.after(() => { if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES; else process.env.GIT_CEILING_DIRECTORIES = ceiling; });
  await assert.rejects(quietlyIn(dir, () => upgrade({})), /not a git repository/);
});

test("upgrade --allow-dirty runs on a dirty tree", async (t) => {
  const root = fixtureRepo(t);
  fs.writeFileSync(path.join(root, "scratch.txt"), "x");
  await quietlyIn(root, () => upgrade({ allowDirty: true }));
  assert.ok(fs.existsSync(path.join(root, "src/modules/project/use-cases/changeProjectStatus.js")));
});

test("a dry run previews generate and code codemods from a copy, then removes it", async (t) => {
  const root = fixtureRepo(t);
  const before = isolatedPreviews(t);
  let summary;
  const { output, error } = await capturedIn(root, async () => { summary = await upgrade({ dryRun: true }); });
  assert.equal(error, null);
  assert.deepEqual(previews(), before, "the temporary copy is removed");
  assert.equal(git(root, "status", "--porcelain"), "");

  assert.ok(summary.results.some((r) => r.id === "register-change-status" && r.status === "applied"));
  assert.ok(summary.wouldChange.added.includes("src/modules/project/use-cases/changeProjectStatus.js"));
  assert.ok(summary.wouldChange.added.includes("src/modules/project/controllers/changeProjectStatus.js"));
  assert.ok(summary.wouldChange.changed.includes("src/modules/project/use-cases/index.js"));
  assert.match(output, /Would change/);
  assert.match(output, /register-change-status\s+src\/modules\/project\/use-cases\/index\.js/);
  assert.match(output, /\+ .*changeProjectStatus/);
  assert.match(output, /After upgrade, doctor would report\n\s+all checks passed/);
  assert.match(output, /Regenerated 2 modules/);
  assert.doesNotMatch(output, /Generated 2 modules/, "generate's own report is summarised");
});

function breakSpec(root) {
  const specPath = path.join(root, "src/modules/project/project.spec.js");
  fs.writeFileSync(specPath, fs.readFileSync(specPath, "utf8").replace('"type": "enum"', '"type": "nope"'));
  git(root, "commit", "-qam", "break the spec");
}

test("a dry run whose upgrade would fail says so, exits non-zero and removes the copy", async (t) => {
  const root = fixtureRepo(t);
  breakSpec(root);
  const before = isolatedPreviews(t);
  const { output, error } = await capturedIn(root, () => upgrade({ dryRun: true }));
  assert.ok(error, "the dry run rejects");
  assert.match(output, /would FAIL/);
  assert.match(output, /at "generate":.*nope/);
  assert.doesNotMatch(output, /nothing written/);
  assert.deepEqual(previews(), before);
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("a failing upgrade reports the failing step honestly and how to undo it", async (t) => {
  const root = fixtureRepo(t);
  breakSpec(root);
  const { output, error } = await capturedIn(root, () => upgrade({}));
  assert.ok(error, "upgrade rejects");
  assert.match(output, /FAILED/);
  assert.match(output, /at "generate":.*nope/);
  assert.doesNotMatch(output, /\bOK\b/);
  assert.doesNotMatch(output, /\nNext\n/);
  assert.doesNotMatch(output, /manual edits/i);
  assert.match(output, /git checkout -- \. && git clean -fd -- \./);

  // The undo it prints restores the project, untracked additions included.
  execFileSync("sh", ["-c", "git checkout -- . && git clean -fd -- ."], { cwd: root });
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("a kimepop.config.js error names the actor snapshot left at the template default", async (t) => {
  const root = fixtureRepo(t);
  fs.writeFileSync(path.join(root, "kimepop.config.js"), "module.exports = { actor: { userId: { type: 'nope' } } };\n");
  git(root, "commit", "-qam", "break the config");
  const { output, error } = await capturedIn(root, () => upgrade({}));
  assert.ok(error);
  assert.match(output, /at "apply kimepop\.config\.js"/);
  assert.match(output, /actorSnapshot\.js is at the template default/);
});

test("upgrade lists roles that may update but not change status", async (t) => {
  const root = fixtureRepo(t);
  fs.mkdirSync(path.join(root, "src/modules/roles/seed"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/modules/roles/seed/roles.json"),
    JSON.stringify([
      { name: "administrator", permissions: ["*"] },
      { name: "editor", permissions: ["project:update", "milestone:update", "milestone:changeStatus"] },
      { name: "manager", permissions: ["project:*"] },
    ])
  );
  git(root, "add", "-A");
  git(root, "commit", "-qm", "seed");
  let summary;
  await quietlyIn(root, async () => { summary = await upgrade({}); });
  assert.deepEqual(summary.roles, [
    'roles/seed/roles.json: role "editor" grants project:update but not project:changeStatus',
  ]);
});

test("a second upgrade applies nothing", async (t) => {
  const root = fixtureRepo(t);
  await quietlyIn(root, () => upgrade({}));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "upgraded");
  let summary;
  await quietlyIn(root, async () => { summary = await upgrade({}); });
  assert.ok(summary.results.length > 0);
  assert.deepEqual(summary.results.filter((r) => r.status !== "already"), []);
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("state records untouched authored files and leaves edited ones out", async (t) => {
  const root = fixtureRepo(t);
  const edited = "src/modules/project/controllers/deleteProject.js";
  fs.appendFileSync(path.join(root, edited), "\n// mine\n");
  git(root, "commit", "-qam", "edit");
  await quietlyIn(root, () => upgrade({}));

  const { authored } = JSON.parse(fs.readFileSync(path.join(root, ".kimepop/state.json"), "utf8"));
  const untouched = "src/modules/project/controllers/createProject.js";
  assert.equal(authored[untouched], hashContent(fs.readFileSync(path.join(root, untouched), "utf8")));
  assert.equal(authored[edited], undefined);
});

/* ---------- final wave: follow-ups ---------- */

test("the upgrade report lists the parent-field backfill as a follow-up", async (t) => {
  const root = fixtureRepo(t);
  const { output, error } = await capturedIn(root, () => upgrade({}));
  assert.equal(error, null);
  assert.match(output, /Follow-ups \(1\)/);
  assert.match(
    output,
    /submodule-parent-field {2}src\/modules\/project\/milestone\/milestone\.spec\.js\n {4}Existing milestone records have no project\. Backfill them, then set required: true on project in src\/modules\/project\/milestone\/milestone\.spec\.js\./
  );
});

/* ---------- final wave: a hand-written change<S>Status is left alone ---------- */

test("a module that already defines changeProjectStatus by hand keeps its actions and is not reported by register-change-status or the role review", async (t) => {
  const root = fixtureRepo(t);
  const P = (...s) => path.join(root, "src/modules/project", ...s);
  const handWritten = "module.exports = function buildChangeProjectStatus() {\n  return async function changeProjectStatus() {};\n};\n";
  fs.writeFileSync(P("use-cases/changeProjectStatus.js"), handWritten);
  fs.mkdirSync(path.join(root, "src/modules/roles/seed"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/modules/roles/seed/roles.json"),
    JSON.stringify([{ name: "editor", permissions: ["project:update", "milestone:update"] }])
  );
  git(root, "add", "-A");
  git(root, "commit", "-qm", "hand-written status change");
  const specBefore = fs.readFileSync(P("project.spec.js"), "utf8");

  let run;
  await quietlyIn(root, async () => { run = await upgrade({}); });

  const action = run.results.find((r) => r.id === "change-status-action" && r.file === "src/modules/project/project.spec.js");
  assert.equal(action.status, "manual");
  assert.match(
    action.instructions,
    /This module already defines changeProjectStatus by hand\. Adding the generated changeStatus action would register a second PATCH \/:id\/status\. Either keep yours and leave `changeStatus` out of actions, or delete yours and add it\./
  );
  assert.equal(fs.readFileSync(P("project.spec.js"), "utf8"), specBefore);
  assert.equal(fs.readFileSync(P("use-cases/changeProjectStatus.js"), "utf8"), handWritten);
  assert.ok(!fs.existsSync(P("controllers/changeProjectStatus.js")), "generate wrote no status controller");

  assert.deepEqual(
    run.results.filter((r) => r.id === "register-change-status" && !r.file.includes("milestone")),
    []
  );
  assert.ok(!run.roles.some((line) => line.includes("project:")), run.roles.join("\n"));
  assert.ok(run.roles.some((line) => line.includes("milestone:update")), "other modules are still reviewed");
});

test("a hand-written controllers/change<S>Status.js alone also keeps changeStatus out", async (t) => {
  const root = fixtureRepo(t);
  const ctx = require("../utils/codemods/context").buildContext(root);
  fs.writeFileSync(path.join(root, "src/modules/project/controllers/changeProjectStatus.js"), "module.exports = () => async () => ({});\n");
  const { runCodemods } = require("../utils/codemods/engine");
  const mod = require("../utils/codemods").find((m) => m.id === "change-status-action");
  const results = await runCodemods([mod], ctx, { phase: "spec" });
  assert.equal(results.find((r) => r.file.endsWith("project.spec.js")).status, "manual");
  assert.equal(results.find((r) => r.file.endsWith("milestone.spec.js")).status, "applied");
});

/* ---------- final wave: a dry run never writes through a symlink ---------- */

test("upgrade --dry-run refuses a project with a symlink pointing outside it", async (t) => {
  const root = fixtureRepo(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-outside-"));
  removeAfter(t, outside);
  fs.writeFileSync(path.join(outside, "keep.txt"), "untouched");
  fs.symlinkSync(outside, path.join(root, "src", "shared"), "dir");
  fs.symlinkSync("../../outside-file", path.join(root, "src", "relative-escape"));
  const before = isolatedPreviews(t).length;

  const { output, error } = await capturedIn(root, () => upgrade({ dryRun: true }));
  assert.ok(error, output);
  assert.match(error.message, /symlink/);
  assert.match(error.message, /src\/shared -> /);
  assert.match(error.message, /src\/relative-escape -> \.\.\/\.\.\/outside-file/);
  assert.equal(previews().length, before, "no preview copy is left behind");
  assert.deepEqual(fs.readdirSync(outside), ["keep.txt"]);
});

test("upgrade --dry-run copies a symlink that stays inside the project as a symlink", async (t) => {
  const root = fixtureRepo(t);
  fs.symlinkSync("modules/project", path.join(root, "src", "project-link"), "dir");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "inside link");
  const { error } = await capturedIn(root, () => upgrade({ dryRun: true }));
  assert.equal(error, null);
  assert.equal(fs.readlinkSync(path.join(root, "src", "project-link")), "modules/project");
});

test("the --allow-dirty failure hint says git checkout also discards earlier uncommitted tracked changes", async (t) => {
  const root = fixtureRepo(t);
  breakSpec(root);
  const { output, error } = await capturedIn(root, () => upgrade({ allowDirty: true }));
  assert.ok(error);
  assert.match(output, /git checkout -- \. also discards changes to tracked files that were uncommitted before the upgrade/);
  assert.match(output, /git clean also deletes untracked files/);
});

test("the upgrade report lists use cases whose factory now takes the policy and enforcePolicy", async (t) => {
  const root = fixtureRepo(t);
  const { output, error } = await capturedIn(root, () => upgrade({}));
  assert.equal(error, null);
  assert.match(output, /hand-built tests constructing these use cases must now pass assertCanAccess<Entity> and enforcePolicy/);
  assert.match(output, /\n    src\/modules\/project\/use-cases\/updateProject\.js\n/);
  assert.doesNotMatch(output.slice(output.indexOf("hand-built tests constructing")), /use-cases\/index\.js/);
});

test("the upgrade report lists use cases whose factory now takes the reference checks", async (t) => {
  const root = fixtureRepo(t);
  const { output, error } = await capturedIn(root, () => upgrade({}));
  assert.equal(error, null);
  assert.match(
    output,
    /hand-built tests constructing these use cases must now supply resolveReferences\/resolveReferencesMany and assertNotReferenced/
  );
  const note = output.slice(output.indexOf("must now supply resolveReferences"));
  // A ref of its own is resolved on create and update; a ref pointing at it
  // is what an archive or delete is refused for.
  for (const file of [
    "src/modules/project/milestone/use-cases/createMilestone.js",
    "src/modules/project/milestone/use-cases/createMilestones.js",
    "src/modules/project/milestone/use-cases/updateMilestone.js",
    "src/modules/project/use-cases/archiveProject.js",
    "src/modules/project/use-cases/deleteProject.js",
  ]) {
    assert.match(note, new RegExp(`\\n    ${file.replace(/[/.]/g, "\\$&")}\\n`));
  }
  assert.doesNotMatch(note.slice(0, note.indexOf("\n\n")), /use-cases\/index\.js/);
});

/* ---------- 3.2.0: upgrading a 3.1.0 project wires custom actions ---------- */

test("upgrading a 3.1.0 project wires the action registry into every routes file, and doctor accepts it", async (t) => {
  const root = fixtureRepo(t, "project-3.1.0");
  let summary;
  const { error } = await capturedIn(root, async () => { summary = await upgrade({}); });
  assert.equal(error, null);
  assert.deepEqual(
    summary.results.filter((r) => r.id === "routes-actions").map((r) => [r.file, r.status]).sort(),
    [
      ["src/modules/invoice/routes/invoiceRoutes.js", "applied"],
      ["src/modules/sale/routes/saleRoutes.js", "applied"],
    ]
  );
  assert.deepEqual(summary.results.filter((r) => r.status === "manual"), []);
  for (const c of ["invoice", "sale"]) {
    const routes = fs.readFileSync(path.join(root, "src/modules", c, "routes", `${c}Routes.js`), "utf8");
    assert.match(routes, /const \{ actionControllers, actionRoutes \} = require\("\.\.\/_generated\/actions"\);/);
    assert.match(routes, /\n    controllers: \{ \.\.\.controllers, \.\.\.actionControllers \},\n/);
    assert.match(routes, /\n    actions: actionRoutes,\n/);
  }

  let failed = false;
  await quietlyIn(root, () => doctor({}).catch(() => (failed = true)));
  assert.equal(failed, false, "doctor must pass after upgrade");

  git(root, "add", "-A");
  git(root, "commit", "-qm", "upgraded");
  let second;
  await quietlyIn(root, async () => { second = await upgrade({}); });
  assert.ok(second.results.length > 0);
  assert.deepEqual(second.results.filter((r) => r.status !== "already"), []);
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("a dry run on a 3.1.0 project lists routes-actions for each module and writes nothing", async (t) => {
  const root = fixtureRepo(t, "project-3.1.0");
  let summary;
  const { output, error } = await capturedIn(root, async () => { summary = await upgrade({ dryRun: true }); });
  assert.equal(error, null);
  assert.equal(git(root, "status", "--porcelain"), "");
  assert.ok(summary.results.some((r) => r.id === "routes-actions" && r.status === "applied" && r.file.endsWith("invoiceRoutes.js")));
  assert.ok(summary.results.some((r) => r.id === "routes-actions" && r.status === "applied" && r.file.endsWith("saleRoutes.js")));
  assert.match(output, /routes-actions\s+src\/modules\/invoice\/routes\/invoiceRoutes\.js/);
  assert.match(output, /routes-actions\s+src\/modules\/sale\/routes\/saleRoutes\.js/);
  assert.match(output, /After upgrade, doctor would report\n\s+all checks passed/);
});

/* ---------- 3.3.0: upgrading converts objectId references and wires the checks ---------- */

test("upgrading a 3.2.0 project turns its objectId reference into a ref, wires the checks, and doctor accepts it", async (t) => {
  const root = fixtureRepo(t, "project-3.2.0");
  let summary;
  const { error } = await capturedIn(root, async () => { summary = await upgrade({}); });
  assert.equal(error, null);

  // project.client was `{ type: "objectId", ref: "client" }` — which 3.3.0's
  // loader refuses, since every kimepop id is a string.
  assert.deepEqual(
    summary.results.filter((r) => r.id === "objectid-to-ref").map((r) => [r.file, r.status]),
    [["src/modules/project/project.spec.js", "applied"]]
  );
  const spec = fs.readFileSync(path.join(root, "src/modules/project/project.spec.js"), "utf8");
  assert.match(spec, /"type": "ref"/);
  assert.match(spec, /"to": "client"/);
  assert.doesNotMatch(spec, /objectId/);

  // Its use cases were untouched, so generate re-rendered them with the
  // checks (task 7) and the code codemods found nothing left to do.
  const createProject = fs.readFileSync(path.join(root, "src/modules/project/use-cases/createProject.js"), "utf8");
  assert.match(createProject, /const copies = await resolveReferences\(\{ next: data \}\);/);
  const deleteClient = fs.readFileSync(path.join(root, "src/modules/client/use-cases/deleteClient.js"), "utf8");
  assert.match(deleteClient, /await assertNotReferenced\(\{ id: clientId, operation: "delete" \}\);/);
  assert.deepEqual(summary.results.filter((r) => r.status === "manual"), []);

  // The conversion is a data change as well as a schema one, and says so.
  const followUp = summary.results.find((r) => r.id === "objectid-to-ref").followUp;
  assert.match(followUp, /store client as ObjectIds/);

  let failed = false;
  const { output } = await capturedIn(root, async () => {
    await doctor({}).catch(() => (failed = true));
  });
  assert.equal(failed, false, output);

  git(root, "add", "-A");
  git(root, "commit", "-qm", "upgraded");
  let second;
  await quietlyIn(root, async () => { second = await upgrade({}); });
  assert.ok(second.results.length > 0);
  assert.deepEqual(second.results.filter((r) => r.status !== "already"), []);
  assert.equal(git(root, "status", "--porcelain"), "");
});

// The shape 3.0.0 projects in the wild actually have: a sub-module whose
// parent field is an objectId pointing at the parent module. Before this was
// fixed, submodule-parent-field marked it `parent: true` while leaving
// `type: "objectId"` — a spec the loader refuses ("parent must be a string or
// ref field") — and objectid-to-ref then turned it into
// `{ parent: true, type: "ref", to: "project" }`, which the loader refuses
// too ("a parent field takes no ref options"). `kimepop upgrade` aborted at
// generate and left the project half-upgraded. Worse, while the sub-module's
// spec did not load, its camelSingular alias was missing from the module
// index, so a *sibling* module's `objectId(milestone)` was silently left
// unconverted.
test("a 3.0.0 sub-module whose parent field is an objectId upgrades, and a sibling ref to it still converts", async (t) => {
  const root = fixtureRepo(t, "project-3.0.0");
  const milestoneSpec = path.join(root, "src/modules/project/milestone/milestone.spec.js");
  fs.writeFileSync(
    milestoneSpec,
    fs.readFileSync(milestoneSpec, "utf8").replace(
      '"fields": {',
      '"fields": {\n    "project": { "type": "objectId", "ref": "project", "required": true, "index": true },'
    )
  );
  // A sibling field pointing at the sub-module by its singular name — the
  // alias that goes missing when the sub-module's spec will not load.
  const projectSpec = path.join(root, "src/modules/project/project.spec.js");
  fs.writeFileSync(
    projectSpec,
    fs.readFileSync(projectSpec, "utf8").replace(
      '"fields": {',
      '"fields": {\n    "headline": { "type": "objectId", "ref": "milestone" },'
    )
  );
  git(root, "commit", "-qam", "a 3.0.0 sub-module with an objectId parent field");

  let summary;
  const { error, output } = await capturedIn(root, async () => { summary = await upgrade({}); });
  assert.equal(error, null, output);

  // The parent field is a parent ref: no `to`, no `objectId`.
  const milestone = fs.readFileSync(milestoneSpec, "utf8");
  assert.match(milestone, /"parent": true/);
  assert.match(milestone, /"type": "ref"/);
  assert.doesNotMatch(milestone, /objectId/);
  assert.doesNotMatch(milestone, /"(to|ref)": "project"/);

  // The sibling's objectId resolved to the sub-module's path.
  assert.match(fs.readFileSync(projectSpec, "utf8"), /"to": "project\/milestone"/);

  assert.deepEqual(summary.results.filter((r) => r.status === "manual"), []);

  let failed = false;
  const run = await capturedIn(root, async () => { await doctor({}).catch(() => (failed = true)); });
  assert.equal(failed, false, run.output);
});

test("an objectId pointing outside the project is left alone, and the loader still refuses one that points at a module", async (t) => {
  const root = fixtureRepo(t, "project-3.2.0");
  const specPath = path.join(root, "src/modules/task/task.spec.js");
  fs.writeFileSync(
    specPath,
    fs.readFileSync(specPath, "utf8").replace(
      /"milestone": \{[\s\S]*?\}/,
      '"milestone": { "type": "objectId", "ref": "legacyMilestone" }'
    )
  );
  git(root, "commit", "-qam", "a foreign objectId");
  let summary;
  const { error } = await capturedIn(root, async () => { summary = await upgrade({}); });
  assert.equal(error, null);
  assert.deepEqual(summary.results.filter((r) => r.id === "objectid-to-ref").map((r) => r.file), [
    "src/modules/project/project.spec.js",
  ]);
  assert.match(fs.readFileSync(specPath, "utf8"), /\{ "type": "objectId", "ref": "legacyMilestone" \}/);
});

test("a 3.2.0 project whose use cases were edited has the checks wired by the codemods, not by generate", async (t) => {
  const root = fixtureRepo(t, "project-3.2.0");
  // An edited authored file is never re-rendered (commands/generate.js), so
  // everything below is the codemods' work.
  const edited = [];
  for (const module of ["client", "project", "project/milestone"]) {
    const dir = path.join(root, "src/modules", module, "use-cases");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".js"))) {
      fs.appendFileSync(path.join(dir, file), "\n// mine\n");
      edited.push(path.join(dir, file));
    }
  }
  git(root, "commit", "-qam", "hand-edited use cases");

  let summary;
  const { error } = await capturedIn(root, async () => { summary = await upgrade({}); });
  assert.equal(error, null);
  assert.deepEqual(summary.results.filter((r) => r.status === "manual"), []);
  const applied = summary.results.filter((r) => r.status === "applied").map((r) => `${r.id} ${r.file}`).sort();
  assert.deepEqual(applied, [
    "objectid-to-ref src/modules/project/project.spec.js",
    "swagger-current-service src/docs/index.js",
    "swagger-current-service src/docs/swagger.config.js",
    "use-cases-assert-not-referenced src/modules/client/use-cases/archiveClient.js",
    "use-cases-assert-not-referenced src/modules/client/use-cases/deleteClient.js",
    "use-cases-assert-not-referenced src/modules/client/use-cases/index.js",
    "use-cases-assert-not-referenced src/modules/project/use-cases/archiveProject.js",
    "use-cases-assert-not-referenced src/modules/project/use-cases/deleteProject.js",
    "use-cases-assert-not-referenced src/modules/project/use-cases/index.js",
    "use-cases-partial-writes src/modules/client/use-cases/archiveClient.js",
    "use-cases-partial-writes src/modules/client/use-cases/changeClientStatus.js",
    "use-cases-partial-writes src/modules/client/use-cases/restoreClient.js",
    "use-cases-partial-writes src/modules/client/use-cases/updateClient.js",
    "use-cases-partial-writes src/modules/project/milestone/use-cases/archiveMilestone.js",
    "use-cases-partial-writes src/modules/project/milestone/use-cases/restoreMilestone.js",
    "use-cases-partial-writes src/modules/project/milestone/use-cases/updateMilestone.js",
    "use-cases-partial-writes src/modules/project/use-cases/archiveProject.js",
    "use-cases-partial-writes src/modules/project/use-cases/changeProjectStatus.js",
    "use-cases-partial-writes src/modules/project/use-cases/restoreProject.js",
    "use-cases-partial-writes src/modules/project/use-cases/updateProject.js",
    "use-cases-partial-writes src/modules/task/use-cases/restoreTask.js",
    "use-cases-resolve-references src/modules/project/milestone/use-cases/createMilestone.js",
    "use-cases-resolve-references src/modules/project/milestone/use-cases/createMilestones.js",
    "use-cases-resolve-references src/modules/project/milestone/use-cases/index.js",
    "use-cases-resolve-references src/modules/project/milestone/use-cases/updateMilestone.js",
    "use-cases-resolve-references src/modules/project/use-cases/createProject.js",
    "use-cases-resolve-references src/modules/project/use-cases/createProjects.js",
    "use-cases-resolve-references src/modules/project/use-cases/index.js",
    "use-cases-resolve-references src/modules/project/use-cases/updateProject.js",
    "use-cases-scope-list src/modules/client/use-cases/listClients.js",
    "use-cases-scope-list src/modules/project/milestone/use-cases/listMilestones.js",
    "use-cases-scope-list src/modules/project/use-cases/listProjects.js",
    "use-cases-scope-list src/modules/task/use-cases/listTasks.js",
    "verify-schema-revision src/db.js",
  ]);
  const bootstrap = fs.readFileSync(path.join(root, "src/db.js"), "utf8");
  assert.match(bootstrap, /await require\("\.\/core\/db\/revisions"\)\.verify\(mongoose\.connection\.db, "mongodb"\)/);
  // The edits are patches, not re-renders: what the developer wrote is still there.
  for (const file of edited) assert.match(fs.readFileSync(file, "utf8"), /\/\/ mine\n$/);

  // The sub-module's 3.2.0 parent check is gone, and so is the wiring it needed.
  const barrel = fs.readFileSync(path.join(root, "src/modules/project/milestone/use-cases/index.js"), "utf8");
  assert.doesNotMatch(barrel, /projectRepository/);
  assert.doesNotMatch(barrel, /BusinessRuleError/);
  assert.match(barrel, /const createMilestone = require\("\.\/createMilestone"\)\(baseDeps\);/);

  let failed = false;
  const { output } = await capturedIn(root, async () => {
    await doctor({}).catch(() => (failed = true));
  });
  assert.equal(failed, false, output);

  git(root, "add", "-A");
  git(root, "commit", "-qm", "upgraded");
  let second;
  await quietlyIn(root, async () => { second = await upgrade({}); });
  assert.deepEqual(second.results.filter((r) => r.status !== "already"), []);
});

/* ---------- re-running upgrade on a current project ---------- */

// bitsmith-guild-server (3.3.1): a custom action that `uses` a sub-module,
// in a module whose actions list has changeStatus taken out on purpose —
// which leaves exactly the seven actions kimepop 3.0.0 wrote.
test("upgrade --dry-run on a current project with `uses` and a narrowed actions list would change nothing", async (t) => {
  const createProject = require("../commands/createProject");
  const generateCommand = require("../commands/generateCommand");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-upgrade-current-"));
  removeAfter(t, scratch);
  await quietlyIn(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");

  const writeSpec = (modulePath, body) => {
    const dir = path.join(root, "src/modules", ...modulePath.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${path.basename(modulePath)}.spec.js`), `module.exports = ${body};\n`);
  };
  writeSpec("journalEntry", `{ name: "journalEntry", fields: { memo: "string!" } }`);
  writeSpec(
    "journalEntry/journalLine",
    `{ name: "journalLine", fields: { journalEntry: { type: "string", required: true, parent: true }, amount: "number!" } }`
  );
  writeSpec(
    "account",
    `{
  name: "account",
  fields: { name: "string!" },
  statuses: ["active", "archived"],
  actions: ["find", "list", "create", "update", "archive", "restore", "delete"],
  bulk: false,
  customActions: {
    trialBalance: { target: "query", path: "trial-balance", uses: ["journalEntry/journalLine"] },
  },
}`
  );
  await quietlyIn(root, () => generateCommand(undefined, {}));
  commitAll(root, "current project");
  const before = treeHash(root);

  let run;
  const { error, output } = await capturedIn(root, async () => { run = await upgrade({ dryRun: true }); });
  assert.equal(error, null, output);
  assert.equal(run.failure, null);
  assert.deepEqual(run.results.filter((r) => r.status !== "already"), []);
  assert.deepEqual(run.results.filter((r) => r.id === "change-status-action"), []);
  assert.deepEqual(run.wouldChange, { added: [], changed: [] });
  assert.equal(treeHash(root), before);
});

// Other upgrades can start or finish while this test is running. Use a
// private temporary root so only this dry run can affect the cleanup check.
function isolatedPreviews(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-upgrade-scratch-"));
  removeAfter(t, dir);
  t.mock.method(os, "tmpdir", () => dir);
  return previews();
}
