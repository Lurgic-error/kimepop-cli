const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { replaceSnippet, runCodemods } = require("../utils/codemods/engine");
const codemods = require("../utils/codemods");

const FIXTURE = path.join(__dirname, "fixtures/project-3.0.0");

function copyFixture(t, fixture = FIXTURE) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-codemod-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.isAbsolute(fixture) ? fixture : path.join(__dirname, "fixtures", fixture), dir, {
    recursive: true,
  });
  return dir;
}

test("replaceSnippet matches across whitespace differences", () => {
  const src = "a(\n    1,\n  2\n);\nrest";
  assert.equal(replaceSnippet(src, "a( 1, 2 );", "b();"), "b();\nrest");
  assert.equal(replaceSnippet(src, "zzz", "b();"), null);
});

const { buildContext } = require("../utils/codemods/context");

async function quietlyIn(dir, fn) {
  const cwd = process.cwd();
  const log = console.log;
  process.chdir(dir);
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
    process.chdir(cwd);
  }
}

/** What `kimepop upgrade` does before the code phase: spec codemods, then generate. */
async function specPhaseAndGenerate(root) {
  const generateCommand = require("../commands/generateCommand");
  await runCodemods(codemods, buildContext(root), { phase: "spec" });
  await quietlyIn(root, () => generateCommand(undefined, {}));
}

/**
 * A project where each codemod has something to do, and how to take that
 * away from it again.
 *
 * Most reach the 3.0.0 fixture as it is. objectid-to-ref needs a spec with
 * an objectId pointing at a module (3.2.0's project.client), and
 * handlers-copy-sync a ref that declares `mode: "sync"`, which no frozen
 * fixture does — so that one is declared here, on a copy.
 */
const SCENARIOS = {
  "objectid-to-ref": {
    fixture: "project-3.2.0",
    // The field is still an objectId at a module, but no longer written out
    // where the spec file can be patched.
    sabotage(root) {
      fs.writeFileSync(
        path.join(root, "src/modules/project/project.spec.js"),
        'const clientRef = { type: "objectId", ref: "client" };\n' +
          'module.exports = { name: "project", basePath: "projects", fields: { name: "string!", client: clientRef } };\n'
      );
    },
  },
  "handlers-copy-sync": {
    fixture: "project-3.2.0",
    prepare(root) {
      const spec = path.join(root, "src/modules/project/project.spec.js");
      const source = fs.readFileSync(spec, "utf8");
      // client becomes the ref its copied label follows (clientName was a
      // hand-copied string field; `copy` synthesises it instead).
      const next = source.replace(
        /"client": \{[\s\S]*?\},\n\s*"clientName": \{[\s\S]*?\}\n/,
        `"client": {
      "type": "ref",
      "to": "client",
      "required": true,
      "copy": { "clientName": "name" },
      "mode": "sync"
    }\n`
      );
      assert.notEqual(next, source, "the sync ref was not declared");
      fs.writeFileSync(spec, next);
    },
  },
};

const scenarioFor = (mod) => SCENARIOS[mod.id] || {};

/** A code-phase codemod runs on a project generate has already brought up to date. */
async function preparedFor(t, mod) {
  const { fixture, prepare } = scenarioFor(mod);
  const root = copyFixture(t, fixture || FIXTURE);
  if (prepare) prepare(root);
  if (mod.phase === "code") await specPhaseAndGenerate(root);
  return root;
}

/** Takes the snippet away, so the codemod can only report a manual edit. */
function sabotage(mod, root, targets) {
  const scenario = scenarioFor(mod);
  if (scenario.sabotage) return scenario.sabotage(root);
  for (const { file } of targets) fs.writeFileSync(file, "// rewritten by hand\nmodule.exports = {};\n");
}

// Files generate writes in their 3.1.0 form, which code codemods find already done.
const writtenByGenerate = (file) => /change\w+Status\.js$/.test(file);

for (const mod of codemods) {
  test(`${mod.id}: applies to its fixture and is idempotent`, async (t) => {
    const root = await preparedFor(t, mod);
    const first = await runCodemods([mod], buildContext(root), { phase: mod.phase, dryRun: false });
    assert.ok(first.length > 0, "no targets found");
    assert.ok(
      first.every((r) => r.status === "applied" || (r.status === "already" && writtenByGenerate(r.file))),
      JSON.stringify(first, null, 2)
    );
    assert.ok(first.some((r) => r.status === "applied"));
    const second = await runCodemods([mod], buildContext(root), { phase: mod.phase, dryRun: false });
    assert.ok(second.every((r) => r.status === "already"), JSON.stringify(second, null, 2));
  });

  test(`${mod.id}: reports a manual edit when the snippet is gone`, async (t) => {
    const root = await preparedFor(t, mod);
    sabotage(mod, root, mod.targets(buildContext(root)));
    const results = await runCodemods([mod], buildContext(root), { phase: mod.phase, dryRun: false });
    assert.ok(results.length > 0, "no targets found");
    assert.ok(
      results.every((r) => r.status === "manual" && r.instructions.length > 20),
      JSON.stringify(results, null, 2)
    );
  });
}

test("dry run changes nothing and returns before/after", async (t) => {
  const root = copyFixture(t);
  const target = path.join(root, "src/modules/project/index.js");
  const before = fs.readFileSync(target, "utf8");
  const ctx = buildContext(root);
  const mount = codemods.find((m) => m.id === "submodule-mount-order");
  const [r] = await runCodemods([mount], ctx, { phase: "code", dryRun: true });
  assert.equal(r.status, "applied");
  assert.ok(r.before && r.after);
  assert.equal(fs.readFileSync(target, "utf8"), before);
});

/* ---------- beyond the brief ---------- */

const vm = require("node:vm");

test("replaceSnippet refuses an ambiguous match", () => {
  assert.equal(replaceSnippet("x();\nx();", "x();", "y();"), null);
});

test("a narrowed actions list is left alone and its barrels are not touched", async (t) => {
  const root = copyFixture(t);
  const specPath = path.join(root, "src/modules/project/project.spec.js");
  fs.writeFileSync(specPath, fs.readFileSync(specPath, "utf8").replace(/\s*"delete"\n/, "\n"));
  const action = codemods.find((m) => m.id === "change-status-action");
  const results = await runCodemods([action], buildContext(root), { phase: "spec" });
  const project = results.find((r) => r.file.endsWith("project.spec.js"));
  assert.equal(project.status, "manual");
  assert.match(project.instructions, /changeStatus/);

  const register = codemods.find((m) => m.id === "register-change-status");
  const touched = register.targets(buildContext(root)).map((x) => x.file);
  assert.ok(!touched.some((f) => f.startsWith(path.join(root, "src/modules/project/use-cases"))));
});

test("all codemods plus generate turn the 3.0.0 fixture into what the generator writes today", async (t) => {
  const root = copyFixture(t);
  const generateCommand = require("../commands/generateCommand");
  const { resolveProject, loadModuleSpec } = require("../utils/project");
  const { useCaseList, generateUseCaseIndex } = require("../generators/useCases");
  const { controllerList, generateControllerIndex } = require("../generators/controllers");

  const spec = await runCodemods(codemods, buildContext(root), { phase: "spec" });
  assert.ok(spec.every((r) => r.status === "applied"), JSON.stringify(spec, null, 2));
  await quietlyIn(root, () => generateCommand(undefined, {}));
  const code = await runCodemods(codemods, buildContext(root), { phase: "code" });
  assert.ok(code.every((r) => r.status !== "manual"), JSON.stringify(code, null, 2));

  const project = resolveProject(root);
  for (const name of ["project", "project/milestone"]) {
    const dir = path.join(project.modulesDir, ...name.split("/"));
    const resolved = loadModuleSpec(project, dir); // loads: the parent field is declared
    const { singular: S, plural: P } = resolved.naming;
    const expected = [
      ...useCaseList(resolved)
        .filter((uc) => !/^(update|archive|restore|delete)\w+s\.js$/.test(uc.file) || uc.file === `create${P}.js`)
        .map((uc) => [`use-cases/${uc.file}`, uc.source]),
      ["use-cases/index.js", generateUseCaseIndex(resolved)],
      ["controllers/index.js", generateControllerIndex(resolved)],
      ...controllerList(resolved)
        .filter((c) => c.file === `find${S}.js` || c.file === `list${P}.js`)
        .map((c) => [`controllers/${c.file}`, c.source]),
    ];
    for (const [file, source] of expected) {
      const actual = fs.readFileSync(path.join(dir, file), "utf8");
      assert.doesNotThrow(() => new vm.Script(actual, { filename: file }));
      assert.equal(actual, source, `${name}/${file}`);
    }
  }

  const index = fs.readFileSync(path.join(project.modulesDir, "project/index.js"), "utf8");
  assert.doesNotThrow(() => new vm.Script(index));
  assert.ok(index.indexOf("routes.use(`/${built.basePath}`") < index.indexOf("routes.use(ownRoutes)"));
  assert.match(fs.readFileSync(path.join(project.modulesDir, "project/milestone/index.js"), "utf8"), /basePath: "milestones"/);
});

/* ---------- review fixes: an upgrade never leaves a project broken ---------- */

const byId = (id) => codemods.find((m) => m.id === id);
const P_DIR = (root, ...s) => path.join(root, "src/modules/project", ...s);
const M_DIR = (root, ...s) => path.join(root, "src/modules/project/milestone", ...s);
const read = (file) => fs.readFileSync(file, "utf8");
const edit = (file, from, to) => {
  const src = read(file);
  const next = src.replace(from, to);
  assert.notEqual(next, src, `edit did not change ${file}`);
  fs.writeFileSync(file, next);
};

/** Every relative require in a barrel resolves to a file on disk. */
function assertRequiresResolve(file) {
  const dir = path.dirname(file);
  for (const [, rel] of read(file).matchAll(/require\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g)) {
    const base = path.resolve(dir, rel);
    const ok = [base, `${base}.js`, path.join(base, "index.js")].some((f) => fs.existsSync(f));
    assert.ok(ok, `${path.relative(dir, file)} requires ${rel}, which does not exist`);
  }
}

function snapshot(files) {
  return new Map(files.map((f) => [f, read(f)]));
}

function assertUnchanged(before) {
  for (const [file, source] of before) assert.equal(read(file), source, `${file} was changed`);
}

test("register-change-status does not register a use case generate did not write (unquoted actions key, reordered)", async (t) => {
  const root = copyFixture(t);
  // Reordered: not the list 3.0.0 wrote, so change-status-action must refuse it —
  // and the barrels must then not reference a changeProjectStatus that never exists.
  edit(P_DIR(root, "project.spec.js"), /"actions": \[\s*"find",\s*"list",/, 'actions: [\n    "list",\n    "find",');
  const spec = await runCodemods(codemods, buildContext(root), { phase: "spec" });
  assert.equal(spec.find((r) => r.id === "change-status-action" && r.file.endsWith("project.spec.js")).status, "manual");
  await quietlyIn(root, () => require("../commands/generateCommand")(undefined, {}));
  assert.ok(!fs.existsSync(P_DIR(root, "use-cases/changeProjectStatus.js")));

  const code = await runCodemods(codemods, buildContext(root), { phase: "code" });
  assert.ok(!code.some((r) => r.id === "register-change-status" && r.file.startsWith("src/modules/project/") && !r.file.includes("milestone") && r.status === "applied"), JSON.stringify(code, null, 2));
  assertRequiresResolve(P_DIR(root, "use-cases/index.js"));
  assertRequiresResolve(P_DIR(root, "controllers/index.js"));
  assertRequiresResolve(M_DIR(root, "use-cases/index.js"));
  assertRequiresResolve(M_DIR(root, "controllers/index.js"));
});

test("change-status-action extends the 3.0.0 list with an unquoted key and single quotes", async (t) => {
  const root = copyFixture(t);
  const spec = P_DIR(root, "project.spec.js");
  const src = read(spec);
  const start = src.indexOf('"actions"');
  const end = src.indexOf("]", start) + 1;
  fs.writeFileSync(spec, src.slice(0, start) + src.slice(start, end).replace('"actions"', "actions").replace(/"/g, "'") + src.slice(end));
  const [r] = (await runCodemods([byId("change-status-action")], buildContext(root), { phase: "spec" })).filter((x) => x.file.endsWith("project.spec.js"));
  assert.equal(r.status, "applied");
  delete require.cache[require.resolve(spec)];
  assert.deepEqual(require(spec).actions, ["find", "list", "create", "update", "archive", "restore", "delete", "changeStatus"]);
  assert.match(read(spec), /\n  actions: \[\n    'find',\n/);
});

test("register-change-status reports manual when the spec declares changeStatus but generate has not run", async (t) => {
  const root = copyFixture(t);
  await runCodemods([byId("change-status-action")], buildContext(root), { phase: "spec" });
  const barrels = [P_DIR(root, "use-cases/index.js"), P_DIR(root, "controllers/index.js")];
  const before = snapshot(barrels);
  const results = await runCodemods([byId("register-change-status")], buildContext(root), { phase: "code" });
  const project = results.filter((r) => !r.file.includes("milestone"));
  assert.equal(project.length, 2, JSON.stringify(results, null, 2));
  assert.ok(project.every((r) => r.status === "manual" && /generate/.test(r.instructions)), JSON.stringify(project, null, 2));
  assertUnchanged(before);
});

test("use-cases-call-policy leaves every use case alone when the barrel needs a manual edit", async (t) => {
  const root = copyFixture(t);
  const index = P_DIR(root, "use-cases/index.js");
  addClockToBaseDeps(root);
  const files = ["findProject", "updateProject", "archiveProject", "restoreProject", "deleteProject", "index"].map((f) => P_DIR(root, `use-cases/${f}.js`));

  const dry = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code", dryRun: true });
  assert.ok(dry.filter((r) => !r.file.includes("milestone")).every((r) => r.status === "manual"), JSON.stringify(dry, null, 2));

  const before = snapshot(files);
  const results = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code" });
  const project = results.filter((r) => !r.file.includes("milestone"));
  assert.equal(project.length, files.length);
  assert.ok(project.every((r) => r.status === "manual" && r.instructions.length > 20), JSON.stringify(project, null, 2));
  assertUnchanged(before);
  // The milestone module is independent and still upgraded.
  assert.ok(results.filter((r) => r.file.includes("milestone")).every((r) => r.status === "applied"));
});

test("submodule-parent-exists leaves the create use cases alone when the barrel needs a manual edit", async (t) => {
  const root = copyFixture(t);
  const index = M_DIR(root, "use-cases/index.js");
  edit(index, 'const { milestoneRepository } = require("../repositories");', 'const repositories = require("../repositories");\nconst { milestoneRepository } = repositories;');
  const files = ["createMilestone", "createMilestones", "index"].map((f) => M_DIR(root, `use-cases/${f}.js`));
  const before = snapshot(files);
  const results = await runCodemods([byId("submodule-parent-exists")], buildContext(root), { phase: "code" });
  assert.equal(results.length, 3);
  assert.ok(results.every((r) => r.status === "manual" && r.instructions.length > 20), JSON.stringify(results, null, 2));
  assertUnchanged(before);
});

test("register-change-status leaves the controllers barrel alone when the use-cases barrel needs a manual edit", async (t) => {
  const root = copyFixture(t);
  await specPhaseAndGenerate(root);
  edit(P_DIR(root, "use-cases/index.js"), "const projectServices = Object.freeze({", "const projectServices = {");
  const before = snapshot([P_DIR(root, "controllers/index.js")]);
  const results = await runCodemods([byId("register-change-status")], buildContext(root), { phase: "code" });
  const project = results.filter((r) => !r.file.includes("milestone"));
  assert.equal(project.length, 2);
  assert.ok(project.every((r) => r.status === "manual"), JSON.stringify(project, null, 2));
  assertUnchanged(before);
});

test("change-status-action: a field named changeStatusReason does not count as the action", async (t) => {
  const root = copyFixture(t);
  edit(P_DIR(root, "project.spec.js"), '"fields": {', '"fields": {\n    "changeStatusReason": { "type": "string" },');
  const results = await runCodemods([byId("change-status-action")], buildContext(root), { phase: "spec" });
  assert.equal(results.find((r) => r.file.endsWith("project.spec.js")).status, "applied");
});

test("change-status-action follows the file's indentation", async (t) => {
  const root = copyFixture(t);
  const spec = P_DIR(root, "project.spec.js");
  fs.writeFileSync(spec, read(spec).replace(/^( +)/gm, (s) => "\t".repeat(s.length / 2)));
  await runCodemods([byId("change-status-action")], buildContext(root), { phase: "spec" });
  assert.match(read(spec), /\n\t"actions": \[\n\t\t"find",\n(\t\t"\w+",\n){6}\t\t"changeStatus"\n\t\]/);
});

test("controllers-pass-actor: a stray mention of actor: httpRequest.user does not count", async (t) => {
  const root = copyFixture(t);
  const file = P_DIR(root, "controllers/findProject.js");
  edit(file, "  return async function findProject", "  // TODO: actor: httpRequest.user\n  return async function findProject");
  const results = await runCodemods([byId("controllers-pass-actor")], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file.endsWith("controllers/findProject.js")).status, "applied");
  assert.match(read(file), /findProject\(\{ \.\.\.input, actor: httpRequest\.user \}\)/);
});

test("register-change-status: a mention without the require and the entry does not count", async (t) => {
  const root = copyFixture(t);
  await specPhaseAndGenerate(root);
  const index = P_DIR(root, "use-cases/index.js");
  edit(index, "const baseDeps = {", "// changeProjectStatus is wired below\nconst baseDeps = {");
  const results = await runCodemods([byId("register-change-status")], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file === "src/modules/project/use-cases/index.js").status, "applied");
  const src = read(index);
  assert.match(src, /const changeProjectStatus = require\("\.\/changeProjectStatus"\)\(baseDeps\);/);
  assert.match(src, /\n  changeProjectStatus,\n\}\);/);
  assert.doesNotThrow(() => new vm.Script(src));
});

test("register-change-status: a barrel with only the require line gains the entry, not a second require", async (t) => {
  const root = copyFixture(t);
  await specPhaseAndGenerate(root);
  const index = P_DIR(root, "use-cases/index.js");
  edit(index, "\nconst projectServices = Object.freeze({", '\nconst changeProjectStatus = require("./changeProjectStatus")(baseDeps);\nconst projectServices = Object.freeze({');
  const results = await runCodemods([byId("register-change-status")], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file === "src/modules/project/use-cases/index.js").status, "applied");
  const src = read(index);
  assert.equal(src.match(/const changeProjectStatus =/g).length, 1);
  assert.doesNotThrow(() => new vm.Script(src));
});

test("submodule-parent-field refuses a stale basePath that appears more than once", async (t) => {
  const root = copyFixture(t);
  const spec = M_DIR(root, "milestone.spec.js");
  edit(spec, "module.exports = {", '// was: "basePath": "milestone"\nmodule.exports = {');
  const before = read(spec);
  const results = await runCodemods([byId("submodule-parent-field")], buildContext(root), { phase: "spec" });
  assert.equal(results.find((r) => r.file.endsWith("milestone.spec.js")).status, "manual");
  assert.equal(read(spec), before);
});

test("engine: output a codemod does not recognise as applied is reported manual and not written", async (t) => {
  const root = copyFixture(t);
  const file = P_DIR(root, "index.js");
  const before = read(file);
  const broken = {
    id: "broken",
    description: "writes something its own isApplied does not accept",
    phase: "code",
    targets: (ctx) => [{ file, module: ctx.modules[0] }],
    isApplied: (source) => source.includes("// upgraded"),
    apply: (source) => `${source}// half-upgraded\n`,
    manual: () => "Add the upgraded marker to src/modules/project/index.js by hand.",
  };
  const [r] = await runCodemods([broken], buildContext(root), { phase: "code" });
  assert.equal(r.status, "manual");
  assert.match(r.instructions, /upgraded marker/);
  assert.match(r.instructions, /not recognised/);
  assert.equal(read(file), before);
});

/* ---------- review fixes 2: the status route waits for its policy ---------- */

// A baseDeps kimepop cannot recognise: built with Object.assign rather than an object literal.
const addClockToBaseDeps = (root) => {
  const file = P_DIR(root, "use-cases/index.js");
  edit(file, "const baseDeps = {", "const baseDeps = Object.assign({ clock: null }, {");
  edit(file, "  handleServiceError,\n};", "  handleServiceError,\n});");
};

test("register-change-status holds back the status route when the use-cases barrel cannot inject the policy", async (t) => {
  const root = copyFixture(t);
  addClockToBaseDeps(root);
  await specPhaseAndGenerate(root);
  assert.match(read(P_DIR(root, "use-cases/changeProjectStatus.js")), /assertCanAccessProject\(/);

  const code = await runCodemods(codemods, buildContext(root), { phase: "code" });
  const register = code.filter((r) => r.id === "register-change-status" && !r.file.includes("milestone"));
  assert.equal(register.length, 2, JSON.stringify(code, null, 2));
  for (const r of register) {
    assert.equal(r.status, "manual", JSON.stringify(r, null, 2));
    assert.match(r.instructions, /assertCanAccessProject/);
  }
  assert.doesNotMatch(read(P_DIR(root, "use-cases/index.js")), /changeProjectStatus/);
  assert.doesNotMatch(read(P_DIR(root, "controllers/index.js")), /changeProjectStatus/);
  // The milestone module is unaffected.
  assert.match(read(M_DIR(root, "use-cases/index.js")), /changeMilestoneStatus/);
});

test("register-change-status agrees in a dry run that use-cases-call-policy will inject the policy", async (t) => {
  const root = copyFixture(t);
  await specPhaseAndGenerate(root);
  const dry = await runCodemods(codemods, buildContext(root), { phase: "code", dryRun: true });
  const register = dry.filter((r) => r.id === "register-change-status");
  assert.equal(register.length, 4);
  assert.ok(register.every((r) => r.status === "applied"), JSON.stringify(register, null, 2));
});

test("use-cases-call-policy: a barrel that imports the policy but does not inject it is not applied", async (t) => {
  const root = copyFixture(t);
  const index = P_DIR(root, "use-cases/index.js");
  edit(index, 'const { ProjectEvents } = require("../events");', 'const { ProjectEvents } = require("../events");\nconst { assertCanAccessProject } = require("../policies");');
  const mod = byId("use-cases-call-policy");
  const target = mod.targets(buildContext(root)).find((x) => x.kind === "index" && x.file === index);
  assert.equal(mod.isApplied(read(index), target), false);

  const results = await runCodemods([mod], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file === "src/modules/project/use-cases/index.js").status, "applied");
  const src = read(index);
  assert.equal(src.match(/require\("\.\.\/policies"\)/g).length, 1);
  assert.match(src, /const baseDeps = \{[^}]*assertCanAccessProject,/);
  assert.doesNotThrow(() => new vm.Script(src));
});

test("use-cases-call-policy leaves find alone while its controller does not pass the actor", async (t) => {
  const root = copyFixture(t);
  const controller = P_DIR(root, "controllers/findProject.js");
  edit(controller, "const result = await projectServices.findProject(input);", "const { projectId } = input;\n      const result = await projectServices.findProject({ projectId });");
  const find = P_DIR(root, "use-cases/findProject.js");
  const before = snapshot([find]);

  const results = await runCodemods(codemods, buildContext(root), { phase: "code" });
  const pass = results.find((r) => r.id === "controllers-pass-actor" && r.file === "src/modules/project/controllers/findProject.js");
  assert.equal(pass.status, "manual");
  assert.match(pass.instructions, /assertCanAccessProject/);
  assert.match(pass.instructions, /null actor/);
  const policy = results.find((r) => r.id === "use-cases-call-policy" && r.file === "src/modules/project/use-cases/findProject.js");
  assert.equal(policy.status, "manual");
  assertUnchanged(before);
  // Everything else in the module is still upgraded.
  assert.equal(results.find((r) => r.id === "use-cases-call-policy" && r.file === "src/modules/project/use-cases/updateProject.js").status, "applied");
});

/* ---------- final wave: the policy's verdict is enforced ---------- */

test("use-cases-call-policy enforces the policy through enforcePolicy, and a 3.0.0 stub returning true still lets the call through", async (t) => {
  const root = copyFixture(t);
  await specPhaseAndGenerate(root);
  await runCodemods(codemods, buildContext(root), { phase: "code" });

  const update = read(P_DIR(root, "use-cases/updateProject.js"));
  assert.match(update, /await enforcePolicy\(assertCanAccessProject\(actor, previous\), "You may not access this project\."\);/);
  const index = read(P_DIR(root, "use-cases/index.js"));
  assert.match(index, /makeEvent,\n  enforcePolicy,\n  handleServiceError,\n\} = require\("\.\.\/\.\.\/\.\.\/core"\);/);

  const { enforcePolicy } = require("../templates/core/utils/policy");
  const { AuthorizationError } = require("../templates/core/builders/errors/types");
  const stubSource = read(P_DIR(root, "policies/project.policy.js"));
  assert.match(stubSource, /return true;/, "the fixture's policy is the 3.0.0 stub");
  const assertCanAccessProject = () => true;

  const build = (policy) =>
    require(P_DIR(root, "use-cases/updateProject.js"))({
      projectRepository: {
        findById: async () => ({ projectId: "p1", version: 1 }),
        updateById: async (_id, next) => next,
      },
      makeProject: (previous) => ({ update: (changes) => ({ toObject: () => ({ ...previous, ...changes }) }) }),
      eventsHandler: { publish() {} },
      ProjectEvents: { UPDATED: "PROJECT_UPDATED" },
      makeEvent: (e) => e,
      assertCanAccessProject: policy,
      enforcePolicy,
      handleServiceError: (error) => { throw error; },
    });

  const updated = await build(assertCanAccessProject)({ projectId: "p1", actor: { userId: "u1" }, changes: { title: "x" } });
  assert.equal(updated.title, "x");
  await assert.rejects(
    () => build(async () => false)({ projectId: "p1", actor: { userId: "u1" }, changes: { title: "x" } }),
    (error) => error instanceof AuthorizationError && error.message === "You may not access this project."
  );
});

test("use-cases-call-policy: a bare policy call whose result is discarded is not applied, and is replaced by the enforced call", async (t) => {
  const root = copyFixture(t);
  const mod = byId("use-cases-call-policy");
  const file = P_DIR(root, "use-cases/archiveProject.js");
  edit(file, "const previous = await projectRepository.findById(projectId);", "const previous = await projectRepository.findById(projectId);\n      assertCanAccessProject(actor, previous);");
  const target = mod.targets(buildContext(root)).find((x) => x.file === file);
  assert.equal(mod.isApplied(read(file), target), false);
  const r = (await runCodemods([mod], buildContext(root), { phase: "code" })).find((x) => x.file.endsWith("project/use-cases/archiveProject.js"));
  assert.equal(r.status, "applied");
  const src = read(file);
  assert.match(src, /await enforcePolicy\(assertCanAccessProject\(actor, previous\), "You may not access this project\."\);/);
  assert.equal(src.match(/assertCanAccessProject\(actor, previous\)/g).length, 1, "the bare call is replaced, not kept");
});

test("use-cases-call-policy: a barrel that injects the policy but not enforcePolicy is not applied", async (t) => {
  const root = copyFixture(t);
  const index = P_DIR(root, "use-cases/index.js");
  edit(index, 'const { ProjectEvents } = require("../events");', 'const { ProjectEvents } = require("../events");\nconst { assertCanAccessProject } = require("../policies");');
  edit(index, "  makeEvent,\n  handleServiceError,\n};", "  makeEvent,\n  assertCanAccessProject,\n  handleServiceError,\n};");
  const mod = byId("use-cases-call-policy");
  const target = mod.targets(buildContext(root)).find((x) => x.kind === "index" && x.file === index);
  assert.equal(mod.isApplied(read(index), target), false);
});

/* ---------- final wave: 3.0.0 route files gain entityName ---------- */

/** The routes file the 3.2.0 module template writes for a module. */
function renderedRoutes({ Singular, Plural, idField, corePath = "../../../core" }) {
  const ejs = require("ejs");
  const template = fs.readFileSync(path.join(__dirname, "../templates/module/routes/__camelSingular__Routes.js.ejs"), "utf8");
  return ejs.render(template, { corePath, Singular, Plural, idField });
}

test("routes-entity-name then routes-actions make a 3.0.0 routes file what the module template writes today", async (t) => {
  const root = copyFixture(t);
  await specPhaseAndGenerate(root);
  const mod = byId("routes-entity-name");
  assert.ok(mod, "routes-entity-name is registered");
  assert.equal(mod.phase, "code");
  const actions = byId("routes-actions");
  assert.ok(actions, "routes-actions is registered");
  assert.equal(actions.phase, "code");
  assert.ok(codemods.indexOf(actions) > codemods.indexOf(mod), "routes-actions runs after routes-entity-name");
  const results = await runCodemods([mod, actions], buildContext(root), { phase: "code" });
  assert.deepEqual(results.map((r) => [r.id, r.file, r.status]).sort(), [
    ["routes-actions", "src/modules/project/milestone/routes/milestoneRoutes.js", "applied"],
    ["routes-actions", "src/modules/project/routes/projectRoutes.js", "applied"],
    ["routes-entity-name", "src/modules/project/milestone/routes/milestoneRoutes.js", "applied"],
    ["routes-entity-name", "src/modules/project/routes/projectRoutes.js", "applied"],
  ]);
  const project = read(P_DIR(root, "routes/projectRoutes.js"));
  assert.doesNotThrow(() => new vm.Script(project));
  assert.equal(project, renderedRoutes({ Singular: "Project", Plural: "Projects", idField: "projectId" }));
  const milestone = read(M_DIR(root, "routes/milestoneRoutes.js"));
  assert.doesNotThrow(() => new vm.Script(milestone));
  assert.equal(
    milestone,
    renderedRoutes({ Singular: "Milestone", Plural: "Milestones", idField: "milestoneId", corePath: "../../../../core" })
  );
});

test("routes-entity-name adds entityPlural to a routes file that already passes entityName", async (t) => {
  const root = copyFixture(t);
  const file = P_DIR(root, "routes/projectRoutes.js");
  edit(file, 'idField: "projectId",', 'idField: "projectId",\n    entityName: "Project",');
  const mod = byId("routes-entity-name");
  const target = mod.targets(buildContext(root)).find((x) => x.file === file);
  assert.equal(mod.isApplied(read(file), target), false);
  const results = await runCodemods([mod], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file.endsWith("projectRoutes.js")).status, "applied");
  assert.match(read(file), /entityName: "Project",\n    entityPlural: "Projects",\n    policies/);
  assert.equal(read(file).match(/entityName/g).length, 1);
});

/* ---------- final wave: a parent field added to existing records is not required yet ---------- */

test("submodule-parent-field adds a missing parent field as required: false with a backfill follow-up", async (t) => {
  const root = copyFixture(t);
  const results = await runCodemods([byId("submodule-parent-field")], buildContext(root), { phase: "spec" });
  const spec = results.find((r) => r.file.endsWith("milestone.spec.js"));
  assert.equal(spec.status, "applied");
  assert.equal(
    spec.followUp,
    "Existing milestone records have no project. Backfill them, then set required: true on project in src/modules/project/milestone/milestone.spec.js."
  );
  const file = M_DIR(root, "milestone.spec.js");
  delete require.cache[require.resolve(file)];
  const loaded = require(file);
  assert.deepEqual(loaded.fields.project, { type: "string", required: false, index: true, parent: true });
  assert.equal(results.find((r) => r.file.endsWith("milestone/index.js")).followUp, undefined);
});

test("submodule-parent-field leaves an existing parent field's required flag as it is, with no follow-up", async (t) => {
  const root = copyFixture(t);
  edit(M_DIR(root, "milestone.spec.js"), '"fields": {', '"fields": {\n    "project": {\n      "type": "string",\n      "required": true\n    },');
  const results = await runCodemods([byId("submodule-parent-field")], buildContext(root), { phase: "spec" });
  const spec = results.find((r) => r.file.endsWith("milestone.spec.js"));
  assert.equal(spec.status, "applied");
  assert.equal(spec.followUp, undefined);
  const file = M_DIR(root, "milestone.spec.js");
  delete require.cache[require.resolve(file)];
  assert.deepEqual(require(file).fields.project, { parent: true, type: "string", required: true });
});

test("submodule-parent-field retypes an objectId parent field and drops its target", async (t) => {
  const root = copyFixture(t);
  edit(
    M_DIR(root, "milestone.spec.js"),
    '"fields": {',
    '"fields": {\n    "project": { "type": "objectId", "ref": "project", "required": true, "index": true },'
  );
  const results = await runCodemods([byId("submodule-parent-field")], buildContext(root), { phase: "spec" });
  const spec = results.find((r) => r.file.endsWith("milestone.spec.js"));
  assert.equal(spec.status, "applied");
  const file = M_DIR(root, "milestone.spec.js");
  delete require.cache[require.resolve(file)];
  // A parent field carries no target of its own — resolveSpec fills it in —
  // so the marker, the type and the target have to move together.
  assert.deepEqual(require(file).fields.project, {
    parent: true,
    type: "ref",
    required: true,
    index: true,
  });
  assert.match(spec.followUp, /store project as ObjectIds/);
});

test("submodule-parent-field refuses a same-named field that points somewhere else", async (t) => {
  const root = copyFixture(t);
  edit(
    M_DIR(root, "milestone.spec.js"),
    '"fields": {',
    '"fields": {\n    "project": { "type": "objectId", "ref": "legacyProject" },'
  );
  const results = await runCodemods([byId("submodule-parent-field")], buildContext(root), { phase: "spec" });
  const spec = results.find((r) => r.file.endsWith("milestone.spec.js"));
  assert.equal(spec.status, "manual");
  assert.match(fs.readFileSync(M_DIR(root, "milestone.spec.js"), "utf8"), /"ref": "legacyProject"/);
});

test("use-cases-call-policy injects enforcePolicy into a core import that carries more names (the 3.0.0 IAM roles barrel)", async (t) => {
  const root = copyFixture(t);
  const index = P_DIR(root, "use-cases/index.js");
  edit(index, "  handleServiceError,\n} = require(", "  handleServiceError,\n  BusinessRuleError,\n} = require(");
  const results = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code" });
  const project = results.filter((r) => !r.file.includes("milestone"));
  assert.ok(project.every((r) => r.status === "applied"), JSON.stringify(project, null, 2));
  assert.match(read(index), /makeEvent,\n  enforcePolicy,\n  handleServiceError,\n  BusinessRuleError,\n\} = require\("\.\.\/\.\.\/\.\.\/core"\);/);
  assert.doesNotThrow(() => new vm.Script(read(index)));
});

test("use-cases-call-policy upgrades a module that already injected and called the policy by hand, bare", async (t) => {
  const root = copyFixture(t);
  const index = P_DIR(root, "use-cases/index.js");
  edit(index, 'const { ProjectEvents } = require("../events");', 'const { ProjectEvents } = require("../events");\nconst { assertCanAccessProject } = require("../policies");\nconst { milestoneRepository } = require("../milestone/repositories");');
  edit(index, "  makeEvent,\n  handleServiceError,\n};", "  makeEvent,\n  assertCanAccessProject,\n  handleServiceError,\n  milestoneRepository,\n};");
  edit(index, "({ projectRepository, handleServiceError });", "({ projectRepository, assertCanAccessProject, handleServiceError });");
  const update = P_DIR(root, "use-cases/updateProject.js");
  edit(update, "  makeEvent,\n  handleServiceError,\n}) {", "  makeEvent,\n  assertCanAccessProject,\n  handleServiceError,\n}) {");
  edit(update, "const previous = await projectRepository.findById(projectId, { includeArchived: true });", "const previous = await projectRepository.findById(projectId, { includeArchived: true });\n\n      // §15.3 — this decides the row.\n      assertCanAccessProject(actor, previous);");

  const results = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code" });
  const project = results.filter((r) => !r.file.includes("milestone"));
  assert.ok(project.every((r) => r.status === "applied"), JSON.stringify(project, null, 2));
  const src = read(index);
  assert.match(src, /makeEvent,\n  assertCanAccessProject,\n  enforcePolicy,\n  handleServiceError,\n  milestoneRepository,\n\};/);
  assert.equal(src.match(/require\("\.\.\/policies"\)/g).length, 1);
  assert.match(src, /findProject = require\("\.\/findProject"\)\(\{ projectRepository, assertCanAccessProject, enforcePolicy, handleServiceError \}\)/);
  const u = read(update);
  assert.match(u, /\/\/ §15\.3 — this decides the row\.\n      await enforcePolicy\(assertCanAccessProject\(actor, previous\), "You may not access this project\."\);/);
  assert.equal(u.match(/assertCanAccessProject\(actor, previous\)/g).length, 1);
  assert.equal(u.match(/^  assertCanAccessProject,$/gm).length, 1);
  for (const f of [src, u]) assert.doesNotThrow(() => new vm.Script(f));
});

test("use-cases-call-policy does not shadow a policy the use case imports itself", async (t) => {
  const root = copyFixture(t);
  const update = P_DIR(root, "use-cases/updateProject.js");
  fs.writeFileSync(update, `const { assertCanAccessProject } = require("../policies/project.policy");\n${read(update)}`);
  edit(update, "const previous = await projectRepository.findById(projectId, { includeArchived: true });", "const previous = await projectRepository.findById(projectId, { includeArchived: true });\n      assertCanAccessProject(actor, previous);");

  const results = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file.endsWith("project/use-cases/updateProject.js")).status, "applied");
  const src = read(update);
  assert.doesNotMatch(src, /^  assertCanAccessProject,$/m, "no destructured dependency shadows the import");
  assert.doesNotMatch(src, /^  enforcePolicy,$/m);
  assert.match(src, /^const \{ assertCanAccessProject \} = require\("\.\.\/policies\/project\.policy"\);\nconst \{ enforcePolicy \} = require\("\.\.\/\.\.\/\.\.\/core\/utils\/policy"\);$/m);
  assert.match(src, /await enforcePolicy\(assertCanAccessProject\(actor, previous\), "You may not access this project\."\);/);

  // A hand-built test that passes only the 3.0.0 dependencies still works.
  const { AuthorizationError } = require("../templates/core/builders/errors/types");
  fs.mkdirSync(path.join(root, "src/core/utils"), { recursive: true });
  fs.copyFileSync(path.join(__dirname, "../templates/core/utils/policy.js"), path.join(root, "src/core/utils/policy.js"));
  fs.mkdirSync(path.join(root, "src/core/builders/errors"), { recursive: true });
  fs.copyFileSync(path.join(__dirname, "../templates/core/builders/errors/types.js"), path.join(root, "src/core/builders/errors/types.js"));
  fs.writeFileSync(P_DIR(root, "policies/project.policy.js"), "module.exports = { assertCanAccessProject: (actor) => actor.userId === 'owner' };\n");
  const build = require(update);
  const updateProject = build({
    projectRepository: { findById: async () => ({ projectId: "p1", version: 1 }), updateById: async (_id, next) => next },
    makeProject: (previous) => ({ update: (changes) => ({ toObject: () => ({ ...previous, ...changes }) }) }),
    eventsHandler: { publish() {} },
    ProjectEvents: { UPDATED: "U" },
    makeEvent: (e) => e,
    handleServiceError: (error) => { throw error; },
  });
  assert.equal((await updateProject({ projectId: "p1", actor: { userId: "owner" }, changes: { title: "x" } })).title, "x");
  await assert.rejects(
    () => updateProject({ projectId: "p1", actor: { userId: "stranger" }, changes: {} }),
    (error) => error.name === "AuthorizationError" && error instanceof Error
  );
  void AuthorizationError;
});

test("use-cases-call-policy imports the policy after an events require that renames what it takes (the 3.0.0 IAM users barrel)", async (t) => {
  const root = copyFixture(t);
  const index = P_DIR(root, "use-cases/index.js");
  edit(index, 'const { ProjectEvents } = require("../events");', 'const { ProjectEvents: generatedProjectEvents } = require("../events");\nconst ProjectEvents = Object.freeze({ ...generatedProjectEvents });');
  const results = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code" });
  const project = results.filter((r) => !r.file.includes("milestone"));
  assert.ok(project.every((r) => r.status === "applied"), JSON.stringify(project, null, 2));
  assert.match(read(index), /require\("\.\.\/events"\);\nconst \{ assertCanAccessProject \} = require\("\.\.\/policies"\);\nconst ProjectEvents = /);
});

/* ---------- re-review: codemods never write a file that does not parse or misbehaves ---------- */

const parses = (src) => assert.doesNotThrow(() => new vm.Script(`(async function () {\n${src}\n})`));

test("engine: an edit whose output does not compile is reported manual and never written", async (t) => {
  const root = copyFixture(t);
  const file = P_DIR(root, "index.js");
  const before = read(file);
  const broken = {
    id: "unparseable",
    description: "writes a syntax error",
    phase: "code",
    targets: (ctx) => [{ file, module: ctx.modules[0] }],
    isApplied: (source) => source.includes("// upgraded"),
    apply: (source) => `${source}\n// upgraded\nconst = ;\n`,
    manual: () => "Make the edit to src/modules/project/index.js by hand.",
  };
  const [r] = await runCodemods([broken], buildContext(root), { phase: "code" });
  assert.equal(r.status, "manual");
  assert.match(r.instructions, /would not parse/);
  assert.equal(read(file), before);
});

test("(A) a barrel importing the policy from ../policies/project.policy gets no second import", async (t) => {
  const root = copyFixture(t);
  const index = P_DIR(root, "use-cases/index.js");
  edit(index, 'const { ProjectEvents } = require("../events");', 'const { ProjectEvents } = require("../events");\nconst { assertCanAccessProject } = require("../policies/project.policy");');
  const results = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file === "src/modules/project/use-cases/index.js").status, "applied");
  const src = read(index);
  assert.equal(src.match(/const \{ assertCanAccessProject \}/g).length, 1);
  parses(src);
});

test("(B) a barrel importing enforcePolicy from core/utils/policy does not also get it from core", async (t) => {
  const root = copyFixture(t);
  const index = P_DIR(root, "use-cases/index.js");
  edit(index, 'const { ProjectEvents } = require("../events");', 'const { ProjectEvents } = require("../events");\nconst { enforcePolicy } = require("../../../core/utils/policy");');
  const results = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file === "src/modules/project/use-cases/index.js").status, "applied");
  const src = read(index);
  const coreImport = src.match(/const \{[^}]*\} = require\("\.\.\/\.\.\/\.\.\/core"\);/)[0];
  assert.doesNotMatch(coreImport, /enforcePolicy/, "not added to the core import");
  assert.equal(src.match(/const \{ enforcePolicy \}/g).length, 1);
  assert.match(src, /const baseDeps = \{[^}]*enforcePolicy,/);
  parses(src);
});

test("(C) a use case importing enforcePolicy at module scope does not also destructure it", async (t) => {
  const root = copyFixture(t);
  const update = P_DIR(root, "use-cases/updateProject.js");
  fs.writeFileSync(update, `const {\n  enforcePolicy,\n} = require("../../../core/utils/policy");\n${read(update)}`);
  const results = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file.endsWith("project/use-cases/updateProject.js")).status, "applied");
  const src = read(update);
  assert.equal(src.match(/^  enforcePolicy,$/gm).length, 1, "only the import binds it; no factory param shadows it");
  assert.match(src, /^  assertCanAccessProject,$/m);
  assert.match(src, /await enforcePolicy\(assertCanAccessProject\(actor, previous\)/);
  parses(src);
});

test("(D) a member call policies.assertCanAccessProject(...) is left for a manual edit", async (t) => {
  const root = copyFixture(t);
  const update = P_DIR(root, "use-cases/updateProject.js");
  edit(update, "const previous = await projectRepository.findById(projectId, { includeArchived: true });", "const previous = await projectRepository.findById(projectId, { includeArchived: true });\n      policies.assertCanAccessProject(actor, previous);");
  const before = read(update);
  const results = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file.endsWith("project/use-cases/updateProject.js")).status, "manual");
  assert.equal(read(update), before);
});

test("a bare policy call inside a sync callback is left for a manual edit", async (t) => {
  const root = copyFixture(t);
  const update = P_DIR(root, "use-cases/updateProject.js");
  edit(update, "const previous = await projectRepository.findById(projectId, { includeArchived: true });", "const previous = await projectRepository.findById(projectId, { includeArchived: true });\n      [previous].forEach(function (p) {\n        assertCanAccessProject(actor, previous);\n      });");
  const before = read(update);
  const results = await runCodemods([byId("use-cases-call-policy")], buildContext(root), { phase: "code" });
  assert.equal(results.find((r) => r.file.endsWith("project/use-cases/updateProject.js")).status, "manual");
  assert.equal(read(update), before);
});

/* ---------- 3.2.0: routes files wire the derived action registry ---------- */

const FIXTURE_3_1_0 = path.join(__dirname, "fixtures/project-3.1.0");

async function prepared310(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-codemod-310-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(FIXTURE_3_1_0, dir, { recursive: true });
  await specPhaseAndGenerate(dir);
  return dir;
}

test("routes-actions makes a 3.1.0 routes file what the 3.2.0 module template writes", async (t) => {
  const root = await prepared310(t);
  const mod = byId("routes-actions");
  const results = await runCodemods([mod], buildContext(root), { phase: "code" });
  assert.deepEqual(results.map((r) => [r.file, r.status]).sort(), [
    ["src/modules/invoice/routes/invoiceRoutes.js", "applied"],
    ["src/modules/sale/routes/saleRoutes.js", "applied"],
  ]);
  for (const [c, S, P] of [["invoice", "Invoice", "Invoices"], ["sale", "Sale", "Sales"]]) {
    const file = path.join(root, "src/modules", c, "routes", `${c}Routes.js`);
    const source = read(file);
    assert.doesNotThrow(() => new vm.Script(source));
    assert.equal(source, renderedRoutes({ Singular: S, Plural: P, idField: `${c}Id` }), c);
    assert.ok(fs.existsSync(path.join(root, "src/modules", c, "_generated/actions.js")), "the registry it requires exists");
  }
  const again = await runCodemods([mod], buildContext(root), { phase: "code" });
  assert.ok(again.every((r) => r.status === "already"), JSON.stringify(again, null, 2));
});

test("routes-actions: names mentioned only in comments do not count as wired", async (t) => {
  const root = await prepared310(t);
  const mod = byId("routes-actions");
  const file = path.join(root, "src/modules/invoice/routes/invoiceRoutes.js");
  fs.writeFileSync(file, `// TODO: wire actionRoutes and actionControllers\n/* actionRoutes, actionControllers */\n${read(file)}`);
  const target = mod.targets(buildContext(root)).find((x) => x.file === file);
  assert.equal(mod.isApplied(read(file), target), false);
  const [result] = (await runCodemods([mod], buildContext(root), { phase: "code" })).filter((r) => r.file.endsWith("invoiceRoutes.js"));
  assert.equal(result.status, "applied");
  assert.equal(read(file).match(/require\("\.\.\/_generated\/actions"\)/g).length, 1);
});

test("routes-actions is all-or-nothing: a hand-changed controllers line leaves the file untouched", async (t) => {
  const root = await prepared310(t);
  const mod = byId("routes-actions");
  const file = path.join(root, "src/modules/invoice/routes/invoiceRoutes.js");
  edit(file, "    controllers,\n    makeControllerCallback,", "    controllers: { ...controllers, extra: () => null },\n    makeControllerCallback,");
  const before = read(file);
  const results = await runCodemods([mod], buildContext(root), { phase: "code" });
  const invoice = results.find((r) => r.file.endsWith("invoiceRoutes.js"));
  assert.equal(invoice.status, "manual");
  assert.match(invoice.instructions, /const \{ actionControllers, actionRoutes \} = require\("\.\.\/_generated\/actions"\);/);
  assert.match(invoice.instructions, /controllers: \{ \.\.\.controllers, \.\.\.actionControllers \},/);
  assert.match(invoice.instructions, /actions: actionRoutes,/);
  assert.equal(read(file), before);
  assert.equal(results.find((r) => r.file.endsWith("saleRoutes.js")).status, "applied");
});

test("routes-actions: a file with only one of the two names is not applied", async (t) => {
  const root = await prepared310(t);
  const mod = byId("routes-actions");
  const file = path.join(root, "src/modules/sale/routes/saleRoutes.js");
  const target = mod.targets(buildContext(root)).find((x) => x.file === file);
  assert.equal(mod.isApplied('const { actionRoutes } = require("../_generated/actions");', target), false);
  assert.equal(mod.isApplied("actionRoutes; actionControllers;", target), true);
});

/* ---------- 3.3.0: references, referenced-by guards and copy sync ---------- */

/** The 3.0.0 fixture, upgraded as far as the codemod before the reference ones. */
async function preparedForReferences(t) {
  const root = copyFixture(t);
  await specPhaseAndGenerate(root);
  const upTo = codemods.slice(0, codemods.findIndex((m) => m.id === "use-cases-resolve-references"));
  await runCodemods(upTo, buildContext(root), { phase: "code" });
  return root;
}

test("a create use case that cannot be converted keeps the parent wiring the barrel supplies", async (t) => {
  const root = await preparedForReferences(t);
  const create = M_DIR(root, "use-cases/createMilestone.js");
  // The 3.1.0 call is no longer the snippet kimepop wrote, so the file is
  // reported rather than rewritten — and must go on working.
  edit(create, "await assertParentExists(data.project);", 'await assertParentExists(data.project || "");');
  const before = read(create);

  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  const byFile = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(byFile["src/modules/project/milestone/use-cases/createMilestone.js"], "manual");
  assert.equal(byFile["src/modules/project/milestone/use-cases/index.js"], "applied");
  assert.equal(read(create), before, "the file kimepop could not convert is untouched");

  const barrel = read(M_DIR(root, "use-cases/index.js"));
  assert.match(barrel, /const \{ projectRepository \} = require\("\.\.\/\.\.\/repositories"\);/);
  assert.match(barrel, /BusinessRuleError,/);
  assert.match(barrel, /const \{ resolveReferences, resolveReferencesMany \} = require\("\.\.\/_generated\/references"\);/);
  // Every dependency the unconverted use case still destructures is supplied.
  for (const name of ["projectRepository", "BusinessRuleError", "ValidationError", "resolveReferences"]) {
    assert.ok(new RegExp(`\\b${name}\\b`).test(barrel), `${name} is not supplied`);
  }
  parses(barrel);
  parses(read(create));
});

test("the referenced-by guard is called after the policy, before anything is written", async (t) => {
  const root = await preparedForReferences(t);
  const results = await runCodemods([byId("use-cases-assert-not-referenced")], buildContext(root), { phase: "code" });
  assert.ok(results.every((r) => r.status === "applied"), JSON.stringify(results, null, 2));
  const archive = read(P_DIR(root, "use-cases/archiveProject.js"));
  assert.ok(
    archive.indexOf("await enforcePolicy(assertCanAccessProject(actor, previous)") <
      archive.indexOf('await assertNotReferenced({ id: projectId, operation: "archive" });'),
    archive
  );
  assert.ok(
    archive.indexOf('await assertNotReferenced({ id: projectId, operation: "archive" });') <
      archive.indexOf("makeProject(previous).archive(actor, reason)"),
    archive
  );
  const del = read(P_DIR(root, "use-cases/deleteProject.js"));
  assert.match(del, /await assertNotReferenced\(\{ id: projectId, operation: "delete" \}\);/);
  // Only the module other modules point at: milestone is pointed at by nobody.
  assert.ok(!results.some((r) => r.file.includes("milestone")), JSON.stringify(results, null, 2));
});

test("objectid-to-ref reads unquoted keys, any key order and the field shorthand", async (t) => {
  const root = copyFixture(t, "project-3.2.0");
  const spec = path.join(root, "src/modules/project/project.spec.js");
  edit(
    spec,
    /"client": \{[\s\S]*?\},/,
    `client: { ref: 'client', required: true, type: 'objectId' },\n    "owner": "objectId(client)!",`
  );
  const results = await runCodemods([byId("objectid-to-ref")], buildContext(root), { phase: "spec" });
  assert.deepEqual(results.map((r) => r.status), ["applied"]);
  const source = read(spec);
  assert.match(source, /client: \{ to: 'client', required: true, type: 'ref' \}/);
  assert.match(source, /"owner": "ref\(client\)!"/);
  assert.doesNotMatch(source, /objectId/);
  parses(source);
  // And loads: the ref now names a module, which the loader accepts.
  const { resolveProject, loadModuleSpec } = require("../utils/project");
  const project = resolveProject(root);
  const resolved = loadModuleSpec(project, path.join(project.modulesDir, "project"));
  assert.deepEqual(
    resolved.refFields.map((r) => [r.name, r.target]),
    [["client", "client"], ["owner", "client"]]
  );
});

test("handlers-copy-sync leaves a module whose refs only snapshot alone", async (t) => {
  const root = copyFixture(t, "project-3.2.0");
  await specPhaseAndGenerate(root); // project.client becomes a ref, with no copy
  assert.deepEqual(byId("handlers-copy-sync").targets(buildContext(root)), []);
});

test("handlers-copy-sync leaves the handlers file exactly as the module template writes it", async (t) => {
  const ejs = require("ejs");
  const mod = byId("handlers-copy-sync");
  const root = await preparedFor(t, mod);
  const results = await runCodemods([mod], buildContext(root), { phase: "code" });
  assert.deepEqual(results.map((r) => [r.file, r.status]), [
    ["src/modules/project/handlers/projectHandlers.js", "applied"],
  ]);
  const expected = await ejs.renderFile(
    path.join(__dirname, "..", "templates/module/handlers/__camelSingular__Handlers.js.ejs"),
    { Singular: "Project", camelSingular: "project", corePath: "../../../core" },
    { async: true }
  );
  assert.equal(read(P_DIR(root, "handlers/projectHandlers.js")), expected);
});

/* ---------- review: an upgrade never leaves a project that cannot run ---------- */

test("a dependency is never injected into a nested literal in baseDeps", async (t) => {
  const root = await preparedForReferences(t);
  const barrel = M_DIR(root, "use-cases/index.js");
  // A hand-edited barrel whose baseDeps holds a nested object: appending
  // "at the end" of a block a regex truncated at the first `}` would put
  // resolveReferences inside `clock`, and every create would call undefined.
  edit(barrel, "const baseDeps = {\n  milestoneRepository,", "const baseDeps = {\n  clock: { now: Date.now },\n  milestoneRepository,");
  const before = read(barrel);

  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  assert.ok(results.every((r) => r.status === "manual"), JSON.stringify(results, null, 2));
  assert.equal(read(barrel), before, "the barrel is untouched");
  assert.doesNotMatch(read(barrel), /clock: \{ now: Date\.now, resolveReferences/);
  // The group holds back with it: no use case starts asking for what the
  // barrel does not supply.
  for (const file of ["createMilestone.js", "createMilestones.js", "updateMilestone.js"]) {
    assert.doesNotMatch(read(M_DIR(root, "use-cases", file)), /resolveReferences/);
  }
});

test("a dependency is never injected into a factory's nested default value", async (t) => {
  const root = await preparedForReferences(t);
  const create = M_DIR(root, "use-cases/createMilestone.js");
  edit(create, "  handleServiceError,\n}) {", '  handleServiceError,\n  options = { strict: true },\n}) {');
  const before = read(create);

  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/milestone/use-cases/createMilestone.js"], "manual");
  assert.equal(read(create), before, "the file is untouched");
  assert.doesNotMatch(read(create), /strict: true, resolveReferences/);
  parses(read(create));
});

test("a parent check the developer wrapped in a condition is a manual edit, not a scoped-out declaration", async (t) => {
  const root = await preparedForReferences(t);
  const create = M_DIR(root, "use-cases/createMilestone.js");
  edit(
    create,
    "      await assertParentExists(data.project);",
    "      if (data.project) {\n        await assertParentExists(data.project);\n      }"
  );
  const before = read(create);

  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/milestone/use-cases/createMilestone.js"], "manual");
  assert.equal(read(create), before, "the file is untouched");
  // Not: `if (...) { const copies = ... }` with `...copies` read outside it.
  assert.doesNotMatch(read(create), /\.\.\.copies/);
  parses(read(create));

  // The barrel keeps supplying what the unconverted file still needs.
  const barrel = read(M_DIR(root, "use-cases/index.js"));
  assert.match(barrel, /const \{ projectRepository \} = require\("\.\.\/\.\.\/repositories"\);/);
});

test("a bulk parent loop inside a condition is a manual edit too", async (t) => {
  const root = await preparedForReferences(t);
  const create = M_DIR(root, "use-cases/createMilestones.js");
  edit(
    create,
    `      // One lookup per distinct parent, not one per item.
      for (const parentId of new Set(items.map((item) => item.project))) {
        await assertParentExists(parentId);
      }`,
    `      if (items.length) {
        for (const parentId of new Set(items.map((item) => item.project))) {
          await assertParentExists(parentId);
        }
      }`
  );
  const before = read(create);
  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/milestone/use-cases/createMilestones.js"], "manual");
  assert.equal(read(create), before);
});

test("the referenced-by guard is never made conditional by a wrapped policy call", async (t) => {
  const root = await preparedForReferences(t);
  const del = P_DIR(root, "use-cases/deleteProject.js");
  edit(
    del,
    '      await enforcePolicy(assertCanAccessProject(actor, previous), "You may not access this project.");',
    '      if (actor) {\n        await enforcePolicy(assertCanAccessProject(actor, previous), "You may not access this project.");\n      }'
  );
  const before = read(del);
  const results = await runCodemods([byId("use-cases-assert-not-referenced")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/use-cases/deleteProject.js"], "manual");
  assert.equal(read(del), before, "a guard inside the condition would let a referenced record be deleted");
  assert.doesNotMatch(read(del), /assertNotReferenced/);
});

test("a block is read and written by counting braces, not by the first } or the indentation", () => {
  const { appendToBlock, topLevelBlock, atSameLevelBefore } = require("../utils/codemods/engine");
  const deps = /const\s+baseDeps\s*=\s*\{/;
  const nested = "const baseDeps = {\n  clock: { now: Date.now },\n  handleServiceError,\n};\n";

  // The nested literal is not the end of the block, and a name inside one is
  // not a dependency the block supplies.
  assert.equal(appendToBlock(nested, deps, ["resolveReferences"]), null);
  assert.match(topLevelBlock(nested, deps), /^const baseDeps = \{\s*clock: ,\s*handleServiceError,\s*\}$/);
  assert.doesNotMatch(topLevelBlock("const baseDeps = {\n  clock: { resolveReferences },\n};\n", deps), /resolveReferences/);

  const flat = "const baseDeps = {\n  handleServiceError,\n};\n";
  assert.match(appendToBlock(flat, deps, ["resolveReferences"]), /handleServiceError,\n  resolveReferences,\n\};/);

  // Same level is a brace count: an unindented wrapper does not fool it.
  const wrapped = "a();\nif (x) {\nb();\n}\nc();\n";
  assert.equal(atSameLevelBefore(wrapped, "b();", "c();"), false);
  assert.equal(atSameLevelBefore(wrapped, "a();", "c();"), true);
});

/* ---------- re-review: sibling blocks are not the same scope ---------- */

test("a parent check and the entity build in sibling blocks is a manual edit, not a declaration in the wrong one", async (t) => {
  const root = await preparedForReferences(t);
  const create = M_DIR(root, "use-cases/createMilestone.js");
  // Braces balance between the call and the statement that reads `copies`
  // — `}` then `{` — but they are different scopes.
  edit(create, "      await assertParentExists(data.project);", "      if (data.project) {\n        await assertParentExists(data.project);\n      }");
  edit(
    create,
    "      const entity = makeMilestone({ ...data, createdBy: actor, lastModifiedBy: actor });",
    "      if (!data.dryRun) {\n        const entity = makeMilestone({ ...data, createdBy: actor, lastModifiedBy: actor });\n        return entity;\n      }"
  );
  const before = read(create);

  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/milestone/use-cases/createMilestone.js"], "manual");
  assert.equal(read(create), before, "the file is untouched");
  assert.doesNotMatch(read(create), /copies/);
});

test("a bulk parent loop and the entities build in sibling blocks is a manual edit too", async (t) => {
  const root = await preparedForReferences(t);
  const create = M_DIR(root, "use-cases/createMilestones.js");
  edit(
    create,
    `      // One lookup per distinct parent, not one per item.
      for (const parentId of new Set(items.map((item) => item.project))) {
        await assertParentExists(parentId);
      }`,
    `      if (items.length) {
        for (const parentId of new Set(items.map((item) => item.project))) {
          await assertParentExists(parentId);
        }
      }`
  );
  edit(
    create,
    `      const entities = items.map((data) =>
        makeMilestone({ ...data, createdBy: actor, lastModifiedBy: actor }).toObject()
      );`,
    `      if (items.length) {
        const entities = items.map((data) =>
          makeMilestone({ ...data, createdBy: actor, lastModifiedBy: actor }).toObject()
        );
        return entities;
      }`
  );
  const before = read(create);

  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/milestone/use-cases/createMilestones.js"], "manual");
  assert.equal(read(create), before);
  assert.doesNotMatch(read(create), /copies/);
});

test("the referenced-by guard is never put in a sibling block of the write it must precede", async (t) => {
  const root = await preparedForReferences(t);
  const archive = P_DIR(root, "use-cases/archiveProject.js");
  edit(
    archive,
    '      await enforcePolicy(assertCanAccessProject(actor, previous), "You may not access this project.");',
    '      if (!actor.isSystem) {\n        await enforcePolicy(assertCanAccessProject(actor, previous), "You may not access this project.");\n      }'
  );
  edit(
    archive,
    "      const archivedEntity = makeProject(previous).archive(actor, reason);",
    "      if (previous) {\n        const archivedEntity = makeProject(previous).archive(actor, reason);\n        return archivedEntity;\n      }"
  );
  const before = read(archive);

  const results = await runCodemods([byId("use-cases-assert-not-referenced")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/use-cases/archiveProject.js"], "manual");
  // A guard inside `if (!actor.isSystem)` would let a system actor archive a
  // record other modules still reference, with doctor none the wiser.
  assert.equal(read(archive), before);
  assert.doesNotMatch(read(archive), /assertNotReferenced/);
});

test("sibling blocks are not the same level, and an inner block between two statements still is", () => {
  const { atSameLevelBefore } = require("../utils/codemods/engine");
  const siblings = "if (a) {\n  x();\n}\nif (b) {\n  y();\n}\n";
  assert.equal(atSameLevelBefore(siblings, "x();", "y();"), false, "} then { balances to zero but is two scopes");
  const withInner = "x();\nif (a) {\n  inner();\n}\ny();\n";
  assert.equal(atSameLevelBefore(withInner, "x();", "y();"), true);
});

test("a customActions input reusing a field name does not make the conversion ambiguous", async (t) => {
  const root = copyFixture(t, "project-3.2.0");
  const spec = path.join(root, "src/modules/project/project.spec.js");
  // `client` appears twice now: the real field, and an action's input.
  edit(
    spec,
    '  "statuses": [',
    `  "customActions": {
    "reassign": {
      "from": ["draft"],
      "to": "active",
      "event": "REASSIGNED",
      "input": { "client": { "type": "objectId", "ref": "client" } }
    }
  },
  "statuses": [`
  );
  const results = await runCodemods([byId("objectid-to-ref")], buildContext(root), { phase: "spec" });
  assert.deepEqual(results.map((r) => r.status), ["applied"]);
  const source = read(spec);
  assert.match(source, /"type": "ref",\n\s*"required": true,\n\s*"to": "client"/);
  // The action's input is left exactly as it was: it is not a spec field.
  assert.match(source, /"input": \{ "client": \{ "type": "objectId", "ref": "client" \} \}/);
  parses(source);
});

/* ---------- re-review 2: the anchor must run before its reader ---------- */

test("a parent check moved below the entity build is a manual edit, not a declaration after its reader", async (t) => {
  const root = await preparedForReferences(t);
  const create = M_DIR(root, "use-cases/createMilestone.js");
  // "Validate the shape before hitting the database" — the same block, but
  // now below the statement that would read `copies`.
  edit(create, "      await assertParentExists(data.project);\n\n", "");
  edit(
    create,
    "      const created = await milestoneRepository.create(entity.toObject());",
    "      await assertParentExists(data.project);\n      const created = await milestoneRepository.create(entity.toObject());"
  );
  const before = read(create);

  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/milestone/use-cases/createMilestone.js"], "manual");
  assert.equal(read(create), before, "the file is untouched");
  assert.doesNotMatch(read(create), /copies/);
});

test("a bulk parent loop moved below items.map is a manual edit too", async (t) => {
  const root = await preparedForReferences(t);
  const create = M_DIR(root, "use-cases/createMilestones.js");
  const loop = `      // One lookup per distinct parent, not one per item.
      for (const parentId of new Set(items.map((item) => item.project))) {
        await assertParentExists(parentId);
      }

`;
  edit(create, loop, "");
  edit(create, "      const created = await milestoneRepository.createMany(entities);", `${loop}      const created = await milestoneRepository.createMany(entities);`);
  const before = read(create);

  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/milestone/use-cases/createMilestones.js"], "manual");
  assert.equal(read(create), before);
  assert.doesNotMatch(read(create), /copies/);
});

test("the referenced-by guard is never inserted after the write it must refuse", async (t) => {
  const root = await preparedForReferences(t);
  const archive = P_DIR(root, "use-cases/archiveProject.js");
  const policy = '      await enforcePolicy(assertCanAccessProject(actor, previous), "You may not access this project.");\n';
  edit(archive, policy, "");
  edit(archive, "      eventsHandler.publish(", `${policy}\n      eventsHandler.publish(`);
  const before = read(archive);

  const results = await runCodemods([byId("use-cases-assert-not-referenced")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/use-cases/archiveProject.js"], "manual");
  assert.equal(read(archive), before, "a guard after archiveById would refuse nothing");
  assert.doesNotMatch(read(archive), /assertNotReferenced/);
});

test("a statement below its reader is not 'before' it, however same-block they are", () => {
  const { atSameLevelBefore } = require("../utils/codemods/engine");
  const source = "reader();\nanchor();\n";
  assert.equal(atSameLevelBefore(source, "anchor();", "reader();"), false);
  assert.equal(atSameLevelBefore(source, "reader();", "anchor();"), true);
});

/* ---------- re-review 2: the barrel follows the engine's verdict ---------- */

test("the barrel keeps the parent wiring when the create edit is one the engine would refuse", async (t) => {
  const root = await preparedForReferences(t);
  const create = M_DIR(root, "use-cases/createMilestone.js");
  // A braceless guard: the codemod's replacement produces
  // `if (...) const copies = ...`, which does not parse — so the engine
  // leaves this file alone, and the barrel must keep feeding it.
  edit(
    create,
    "      await assertParentExists(data.project);",
    "      if (data.project !== undefined) await assertParentExists(data.project);"
  );
  const before = read(create);

  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/milestone/use-cases/createMilestone.js"], "manual");
  assert.equal(read(create), before);

  const barrel = read(M_DIR(root, "use-cases/index.js"));
  assert.match(barrel, /const \{ projectRepository \} = require\("\.\.\/\.\.\/repositories"\);/);
  assert.match(barrel, /BusinessRuleError,/);
  assert.match(barrel, /ValidationError,/);
  assert.match(barrel, /const createMilestone = require\("\.\/createMilestone"\)\(\{ \.\.\.baseDeps, projectRepository \}\);/);
  parses(barrel);
  parses(read(create));

  // And it stays that way: a second run has nothing new to say.
  const again = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  assert.equal(
    again.find((r) => r.file.endsWith("createMilestone.js")).status,
    "manual"
  );
  assert.match(read(M_DIR(root, "use-cases/index.js")), /projectRepository/);
});

/* ---------- re-review 3: a name the file already binds is never introduced ---------- */

for (const [kind, file, binding, reader] of [
  [
    "create",
    "createMilestone.js",
    "  const copies = Number(1);",
    "copies",
  ],
  [
    "bulk create",
    "createMilestones.js",
    "  const index = 0;",
    "index",
  ],
]) {
  test(`${kind}: an outer \`${reader}\` is not shadowed — the file is a manual edit`, async (t) => {
    const root = await preparedForReferences(t);
    const target = M_DIR(root, "use-cases", file);
    // Declared outside the use case and read inside it: the codemod's own
    // declaration would shadow it, legally and silently.
    edit(target, "}) {\n", `}) {\n${binding}\n`);
    const before = read(target);

    const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
    const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
    assert.equal(status[`src/modules/project/milestone/use-cases/${file}`], "manual");
    assert.equal(read(target), before, "the file is untouched");
    assert.doesNotMatch(read(target), /resolveReferences/);
  });
}

test("update: an outer `applied` is not shadowed — the file is a manual edit", async (t) => {
  const root = await preparedForReferences(t);
  const update = M_DIR(root, "use-cases/updateMilestone.js");
  edit(update, "}) {\n", "}) {\n  const applied = new Date();\n");
  const before = read(update);

  const results = await runCodemods([byId("use-cases-resolve-references")], buildContext(root), { phase: "code" });
  const status = Object.fromEntries(results.map((r) => [r.file, r.status]));
  assert.equal(status["src/modules/project/milestone/use-cases/updateMilestone.js"], "manual");
  assert.equal(read(update), before);
  assert.doesNotMatch(read(update), /resolveReferences/);
});

test("a freshly generated 3.3.0 project has nothing for any code codemod to do", async (t) => {
  const createProject = require("../commands/createProject");
  const generateCommand = require("../commands/generateCommand");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-codemod-fresh-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await quietlyIn(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  const writeSpec = (modulePath, spec) => {
    const dir = path.join(root, "src/modules", ...modulePath.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${spec.name}.spec.js`), `module.exports = ${JSON.stringify(spec, null, 2)};\n`);
  };
  // A module that is referred to, one that refers (with a synced copy), and a
  // sub-module whose parent field is a ref.
  writeSpec("client", { name: "client", statuses: ["active", "archived"], fields: { name: "string!" } });
  writeSpec("project", {
    name: "project",
    fields: {
      name: "string!",
      client: { type: "ref", to: "client", required: true, copy: { clientName: "name" }, mode: "sync" },
    },
  });
  writeSpec("project/milestone", {
    name: "milestone",
    fields: { project: { type: "string", required: true, parent: true }, title: "string!" },
  });
  await quietlyIn(root, () => generateCommand(undefined, {}));

  const results = await runCodemods(codemods, buildContext(root), { phase: "code" });
  assert.ok(results.length > 0, "no targets found");
  assert.ok(
    results.every((r) => r.status === "already"),
    JSON.stringify(results.filter((r) => r.status !== "already"), null, 2)
  );
});

test("copy-sync persistence upgrade covers record writes and declines hand-edited calls", () => {
  const mod = codemods.find((entry) => entry.id === "use-cases-partial-writes");
  assert.ok(mod, "partial-write upgrade must exist");
  const { normalizeSpec } = require("../utils/spec");
  const { withPaths } = require("../utils/modulePaths");
  const { useCaseList } = require("../generators/useCases");
  const { actionFileList } = require("../generators/actionFiles");
  const spec = withPaths(normalizeSpec({ name: "invoice", statuses: ["draft", "paid"], fields: { title: "string!" }, customActions: { pay: { from: ["draft"], to: "paid", event: "PAID" } } }));
  const module = { spec, naming: spec.naming, dir: "/not-written", name: "invoice" };
  const sources = [...useCaseList(spec).map(u => [`use-cases/${u.file}`, u.source]), ...actionFileList(spec)];
  let checked = 0;
  for (const [file, source] of sources) {
    const target = mod.targetFor(module, file, source);
    if (!target) continue;
    checked++;
    const old = source.replace(/^\s*previous,\n/gm, "\n").replace(/^\s*changedFields: Object.keys\([^\n]+\),\n/gm, "\n").replace(", { previous });", ");");
    assert.equal(mod.isApplied(old, target), false, file);
    const next = mod.apply(old, target);
    assert.ok(next, file);
    assert.equal(mod.isApplied(next, target), true, file);
    assert.equal(mod.apply(old.replaceAll(".toObject()", ".customSnapshot()"), target), null, file);
  }
  assert.equal(checked, 5, "update, archive, restore, status, and record action");
});

/* ---------- the context resolves specs through the loader generate and doctor use ---------- */

/** A project created by this kimepop, with `specs` ({ modulePath: rawSpec }) written and generated. */
async function freshProject(t, specs) {
  const createProject = require("../commands/createProject");
  const generateCommand = require("../commands/generateCommand");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-codemod-fresh-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await quietlyIn(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  for (const [modulePath, spec] of Object.entries(specs)) {
    const dir = path.join(root, "src/modules", ...modulePath.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${spec.name}.spec.js`), `module.exports = ${JSON.stringify(spec, null, 2)};\n`);
  }
  await quietlyIn(root, () => generateCommand(undefined, {}));
  return root;
}

/** A custom action that `uses` a sub-module, as bitsmith-guild-server's account module does. */
const USES_A_SUB_MODULE = {
  journalEntry: { name: "journalEntry", fields: { memo: "string!" } },
  "journalEntry/journalLine": {
    name: "journalLine",
    fields: { journalEntry: { type: "string", required: true, parent: true }, amount: "number!" },
  },
  account: {
    name: "account",
    statuses: ["active", "closed", "archived"],
    fields: { name: "string!" },
    customActions: {
      trialBalance: { target: "query", path: "trial-balance", uses: ["journalEntry/journalLine"] },
      close: { from: ["active"], to: "closed", event: "CLOSED", uses: ["journalEntry/journalLine"] },
    },
  },
};

test("the context's spec is the loader's: a custom action's `uses` is resolved", async (t) => {
  const root = await freshProject(t, USES_A_SUB_MODULE);
  const { resolveProject, loadModuleSpec } = require("../utils/project");

  const ctx = buildContext(root);
  const account = ctx.modules.find((m) => m.name === "account");
  const loaded = loadModuleSpec(resolveProject(root), account.dir);
  assert.deepEqual(account.spec, loaded);
  assert.equal(account.spec.usesSpecs["journalEntry/journalLine"].naming.camelSingular, "journalLine");

  // use-cases-partial-writes renders actions/<name>/* to find its targets,
  // which names the dependencies each `uses` injects.
  const results = await runCodemods(codemods, ctx, { phase: "code" });
  assert.ok(results.some((r) => r.file === "src/modules/account/actions/close/closeAccount.js"), JSON.stringify(results.map((r) => r.file), null, 2));
  assert.deepEqual(results.filter((r) => r.status !== "already"), []);
});

test("a spec the loader refuses still resolves tolerantly, so a pre-upgrade project yields targets", (t) => {
  // 3.0.0's milestone has no `parent: true` field, which resolveSpec refuses.
  const root = copyFixture(t);
  const { resolveProject, loadModuleSpec } = require("../utils/project");
  const milestone = buildContext(root).modules.find((m) => m.name === "project/milestone");
  assert.throws(() => loadModuleSpec(resolveProject(root), milestone.dir), /parent: true/);
  assert.equal(milestone.spec.naming.camelSingular, "milestone");
  assert.equal(milestone.spec.parentSpec.naming.camelSingular, "project");
});

/* ---------- change-status-action is a 3.0.0 → 3.1.0 migration, not a standing rule ---------- */

/**
 * project-3.1.0 with changeStatus taken out of invoice by hand: its actions
 * are back to the seven 3.0.0 wrote, and the use case and controller are gone.
 */
function withoutChangeStatus(t) {
  const root = copyFixture(t, "project-3.1.0");
  const spec = path.join(root, "src/modules/invoice/invoice.spec.js");
  edit(spec, /,\s*"changeStatus"\s*\]/, "\n  ]");
  for (const dir of ["use-cases", "controllers"]) {
    fs.rmSync(path.join(root, "src/modules/invoice", dir, "changeInvoiceStatus.js"));
  }
  delete require.cache[require.resolve(spec)];
  assert.deepEqual(require(spec).actions, ["find", "list", "create", "update", "archive", "restore", "delete"]);
  return { root, spec };
}

test("change-status-action leaves a project recorded at 3.1.0 or later alone", async (t) => {
  const { root, spec } = withoutChangeStatus(t);
  const before = read(spec);
  const ctx = buildContext(root);
  assert.equal(ctx.kimepopVersion, "3.1.0");
  const results = await runCodemods([byId("change-status-action")], ctx, { phase: "spec" });
  assert.deepEqual(results, []);
  assert.equal(read(spec), before);
});

test("change-status-action still extends the same spec when no upgrade to 3.1.0 is recorded", async (t) => {
  const { root, spec } = withoutChangeStatus(t);
  const statePath = path.join(root, ".kimepop/state.json");
  const { kimepopVersion, ...state } = JSON.parse(read(statePath));
  assert.equal(kimepopVersion, "3.1.0");

  // A newer CLI's generate records hashes but claims no version (utils/state.js).
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  let results = await runCodemods([byId("change-status-action")], buildContext(root), { phase: "spec", dryRun: true });
  assert.equal(results.find((r) => r.file.endsWith("invoice.spec.js")).status, "applied");

  // No .kimepop at all is what 3.0.0 wrote.
  fs.rmSync(path.join(root, ".kimepop"), { recursive: true });
  results = await runCodemods([byId("change-status-action")], buildContext(root), { phase: "spec" });
  assert.equal(results.find((r) => r.file.endsWith("invoice.spec.js")).status, "applied");
  delete require.cache[require.resolve(spec)];
  assert.ok(require(spec).actions.includes("changeStatus"));
});

test("versionAtLeast compares release numbers, not strings", () => {
  const { versionAtLeast } = require("../utils/state");
  assert.equal(versionAtLeast("3.1.0", "3.1.0"), true);
  assert.equal(versionAtLeast("3.10.0", "3.9.2"), true);
  assert.equal(versionAtLeast("3.3.1", "3.1.0"), true);
  assert.equal(versionAtLeast("3.0.9", "3.1.0"), false);
  assert.equal(versionAtLeast("2.9.9", "3.1.0"), false);
  assert.equal(versionAtLeast("3.1.0-beta.1", "3.1.0"), false);
  for (const unknown of [undefined, null, "", "latest", 3]) assert.equal(versionAtLeast(unknown, "3.1.0"), false);
});
