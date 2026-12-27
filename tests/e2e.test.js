const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const createProject = require("../commands/createProject");
const addModule = require("../commands/addModule");
const addSubModule = require("../commands/addSubModule");
const generateCommand = require("../commands/generateCommand");

/** Runs a command with cwd pointed at a scratch directory and output muted. */
async function inScratch(dir, fn) {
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

function walk(dir, filter = () => true) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      out.push(...walk(full, filter));
    } else if (filter(full)) {
      out.push(full);
    }
  }
  return out;
}


/**
 * Runs fn with a generated project's runtime requirable from this repository:
 * express and jsonwebtoken resolve to this package's devDependencies, and
 * mongoose and pino — runtime dependencies of a generated project that the
 * generator itself must never install — are replaced by inert stubs.
 */
function withGeneratedRuntime(fn) {
  const Module = require("node:module");
  const resolved = {
    express: require.resolve("express"),
    jsonwebtoken: require.resolve("jsonwebtoken"),
  };
  function FakeSchema(definition, options) { this.obj = definition; this.options = options; }
  for (const method of ["index", "pre", "post", "plugin", "set"]) FakeSchema.prototype[method] = function () { return this; };
  FakeSchema.Types = { Mixed: "Mixed", ObjectId: "ObjectId" };
  const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
  const stubs = {
    "kimepop-stub:mongoose": { Schema: FakeSchema, Types: FakeSchema.Types, model: (name) => ({ modelName: name }), models: {}, connection: {} },
    "kimepop-stub:pino": Object.assign(() => logger, { stdSerializers: {} }),
  };
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (resolved[request]) return resolved[request];
    if (request === "mongoose" || request === "pino") return `kimepop-stub:${request}`;
    return original.call(this, request, ...rest);
  };
  for (const [id, exports] of Object.entries(stubs)) require.cache[id] = { id, filename: id, loaded: true, exports };
  try {
    return fn();
  } finally {
    Module._resolveFilename = original;
    for (const id of Object.keys(stubs)) delete require.cache[id];
  }
}

test("a generated project and module are syntactically valid throughout", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-e2e-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");

  // Phase 1: the app skeleton must be there before any module exists.
  for (const file of [
    "package.json",
    ".env.example",
    ".gitignore",
    "Dockerfile",
    "docker-compose.yml",
    "src/app.js",
    "src/index.js",
    "src/db.js",
    "src/config/index.js",
    "src/middleware/authenticate.js",
    "src/middleware/errorHandler.js",
    "src/middleware/requestContext.js",
    "src/modules/index.js",
    "src/core/index.js",
  ]) {
    assert.ok(fs.existsSync(path.join(root, file)), `missing ${file}`);
  }

  await inScratch(root, () =>
    addModule("asset", {
      domain: "assetManagement",
      fields: "name:string!,category:enum(ICT,Furniture)!,acquiredOn:date!",
      statuses: "draft,active,archived",
    })
  );
  await inScratch(root, () =>
    addSubModule("asset", "disposal", { fields: "method:enum(auction,transfer)!" })
  );

  const { loadModuleSpec, resolveProject } = require("../utils/project");
  const project = resolveProject(root);
  const sub = loadModuleSpec(project, path.join(root, "src/modules/asset/disposal"));
  assert.equal(sub.routePath, "assets/disposals");
  assert.equal(sub.parentField.name, "asset");

  const files = walk(root, (f) => f.endsWith(".js"));
  assert.ok(files.length > 60, `only ${files.length} files generated`);

  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    assert.doesNotThrow(
      () => new vm.Script(source, { filename: file }),
      `${path.relative(root, file)} does not parse`
    );
  }
});

test("regenerating rewrites derived files and preserves authored ones", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-regen-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("asset", { fields: "name:string!" }));

  const moduleDir = path.join(root, "src", "modules", "asset");
  const authored = path.join(moduleDir, "use-cases", "createAsset.js");
  const derived = path.join(moduleDir, "_generated", "validators.js");

  const marker = "\n// a developer's own change\n";
  fs.appendFileSync(authored, marker);

  // Add a field to the spec, exactly as a developer would.
  const specPath = path.join(moduleDir, "asset.spec.js");
  fs.writeFileSync(
    specPath,
    fs
      .readFileSync(specPath, "utf8")
      .replace(
        '"fields": {',
        '"fields": {\n    "serialNumber": { "type": "string", "required": true },'
      )
  );

  await inScratch(root, () => generateCommand("asset", {}));

  assert.ok(
    fs.readFileSync(authored, "utf8").includes(marker.trim()),
    "an authored file was overwritten"
  );

  // The new field must reach every derived layer from that one edit.
  for (const file of [
    derived,
    path.join(moduleDir, "_generated", "schema.js"),
    path.join(moduleDir, "_generated", "fieldRules.js"),
    path.join(moduleDir, "_generated", "asset.swagger.js"),
    path.join(moduleDir, "docs", "API.md"),
    path.join(moduleDir, "tests", "_generated", "entity.test.js"),
  ]) {
    assert.match(
      fs.readFileSync(file, "utf8"),
      /serialNumber/,
      `${path.basename(file)} did not pick up the new field`
    );
  }
});

test("a module name that escapes src/modules is refused", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-safe-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");

  for (const name of ["../escape", "..", "a/../../b", "with space", "9leading"]) {
    await assert.rejects(
      () => inScratch(root, () => addModule(name, {})),
      /invalid/i,
      `accepted unsafe module name: ${name}`
    );
  }
});

test("adding a module that already exists is refused with guidance", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-dup-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("asset", { fields: "name:string!" }));

  await assert.rejects(
    () => inScratch(root, () => addModule("asset", {})),
    /already exists[\s\S]*kimepop generate/
  );
});

test("commands outside a project fail with an actionable message", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-noproj-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await assert.rejects(
    () => inScratch(scratch, () => addModule("asset", {})),
    /Not inside a kimepop project/
  );
});

test("--dry-run writes nothing", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-dry-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo", { dryRun: true }));
  assert.equal(fs.existsSync(path.join(scratch, "demo", "package.json")), false);
});

test("declared actor fields reach core, the schema and the OpenAPI document", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-actor-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");

  // A fresh project ships the zero-declaration default.
  const generatedPath = path.join(root, "src", "core", "_generated", "actorSnapshot.js");
  assert.ok(fs.existsSync(generatedPath), "core must be self-contained before generate");
  assert.deepEqual(require(generatedPath).ACTOR_FIELDS, ["userId", "fullName", "email"]);

  fs.writeFileSync(
    path.join(root, "kimepop.config.js"),
    'module.exports = { actor: { employeeId: { type: "string", index: true } } };\n'
  );

  await inScratch(root, () => addModule("asset", { fields: "name:string!" }));

  delete require.cache[require.resolve(generatedPath)];
  assert.deepEqual(require(generatedPath).ACTOR_FIELDS, [
    "userId",
    "fullName",
    "email",
    "employeeId",
  ]);

  const swagger = fs.readFileSync(
    path.join(root, "src", "docs", "_generated", "actor.swagger.js"),
    "utf8"
  );
  assert.match(swagger, /employeeId:/);

  // And the OpenAPI schema is defined exactly once.
  const schemasFile = fs.readFileSync(
    path.join(root, "src", "docs", "swagger.schemas.js"),
    "utf8"
  );
  assert.doesNotMatch(schemasFile, /ActorSnapshot:/, "must not be defined twice");
});

test("the auth scaffold carries no hardcoded organisational fields", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-authfields-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");

  const authenticateSource = fs.readFileSync(
    path.join(root, "src", "middleware", "authenticate.js"),
    "utf8"
  );
  const configSource = fs.readFileSync(path.join(root, "src", "config", "index.js"), "utf8");

  await inScratch(root, () => addModule("asset", { fields: "name:string!" }));

  // A module's derived entity test is the first actor object a developer
  // reads — it must not teach the org chart the framework removed either.
  const derivedTestFiles = walk(
    root,
    (f) => f.includes(`${path.sep}tests${path.sep}_generated${path.sep}`) && f.endsWith(".test.js")
  );
  assert.ok(derivedTestFiles.length > 0, "no derived test files found under src/modules");

  // employeeId/designation/office were the removed org-chart assumption; only
  // core/_generated/actorSnapshot.js's declared-field mechanism may reintroduce
  // them, never a hardcoded key in the scaffold or a generated test fixture.
  for (const source of [authenticateSource, configSource, ...derivedTestFiles.map((f) => fs.readFileSync(f, "utf8"))]) {
    assert.doesNotMatch(source, /employeeId:/);
    assert.doesNotMatch(source, /designation:/);
    assert.doesNotMatch(source, /office:/);
  }

  // toUser must derive its shape from ACTOR_FIELDS, not a hardcoded list, so
  // a project-declared field is picked up with no template edit.
  assert.match(
    authenticateSource,
    /require\(["']\.\.\/core\/_generated\/actorSnapshot["']\)/
  );
  assert.match(authenticateSource, /for \(const field of ACTOR_FIELDS\)/);

  // A claim name is attacker-controlled input reflected off a JWT payload.
  // `claimName in claims` walks the prototype chain, so a declared field
  // literally named e.g. "constructor" would read Object's constructor
  // function off the prototype rather than correctly finding no claim.
  assert.doesNotMatch(authenticateSource, /claimName in claims/);
  assert.match(
    authenticateSource,
    /Object\.prototype\.hasOwnProperty\.call\(claims, claimName\)/
  );

  // devUser must derive its shape from ACTOR_FIELDS too — like toUser above,
  // not a hardcoded userId/fullName/email literal — so a field declared
  // after go-live is populated under AUTH_MODE=dev with no template edit.
  assert.match(
    configSource,
    /require\(["']\.\.\/core\/_generated\/actorSnapshot["']\)/
  );
  assert.match(configSource, /ACTOR_FIELDS\.map/);
  assert.match(configSource, /permissions:\s*\["\*"\]/);
});

test("devUser actually populates a declared actor field under AUTH_MODE=dev", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-devuser-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");

  fs.writeFileSync(
    path.join(root, "kimepop.config.js"),
    'module.exports = { actor: { employeeId: { type: "string" } } };\n'
  );
  await inScratch(root, () => generateCommand(undefined, {}));

  // src/config/index.js requires "dotenv", which is not installed in this
  // scratch project (no npm install runs in this suite) — stub it so the
  // real, rendered config module can be exercised directly.
  const Module = require("node:module");
  const originalRequire = Module.prototype.require;
  Module.prototype.require = function (id) {
    if (id === "dotenv") return { config: () => {} };
    return originalRequire.apply(this, arguments);
  };

  const configPath = path.join(root, "src", "config", "index.js");
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    DEV_USER_EMPLOYEE_ID: process.env.DEV_USER_EMPLOYEE_ID,
  };
  process.env.NODE_ENV = "development";
  process.env.DEV_USER_EMPLOYEE_ID = "EMP-999";

  let config;
  try {
    delete require.cache[require.resolve(configPath)];
    ({ config } = require(configPath));
  } finally {
    Module.prototype.require = originalRequire;
    delete require.cache[require.resolve(configPath)];
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  assert.equal(
    config.auth.devUser.employeeId,
    "EMP-999",
    "a declared field must read its DEV_USER_* env var, following the existing convention"
  );
  assert.equal(config.auth.devUser.userId, "dev-user");
  assert.equal(config.auth.devUser.fullName, "Local Developer");
  assert.equal(config.auth.devUser.email, "dev@localhost");
  assert.deepEqual(config.auth.devUser.permissions, ["*"]);
});

test("a bad kimepop.config.js fails with a message naming the problem", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-badcfg-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");

  fs.writeFileSync(
    path.join(root, "kimepop.config.js"),
    'module.exports = { actor: { userId: "string" } };\n'
  );

  await assert.rejects(
    () => inScratch(root, () => addModule("asset", { fields: "name:string!" })),
    /provided by core/
  );
});

test("generate applies kimepop.config.js even when no modules exist yet", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-noconfigmods-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");

  fs.writeFileSync(
    path.join(root, "kimepop.config.js"),
    'module.exports = { actor: { employeeId: { type: "string" } } };\n'
  );

  // No module exists yet — this must not throw, and must still apply the
  // project config, per docs/UPGRADING.md's "edit the config, run generate".
  await inScratch(root, () => generateCommand(undefined, {}));

  const generatedPath = path.join(root, "src", "core", "_generated", "actorSnapshot.js");
  delete require.cache[require.resolve(generatedPath)];
  assert.deepEqual(require(generatedPath).ACTOR_FIELDS, [
    "userId",
    "fullName",
    "email",
    "employeeId",
  ]);
});

test("create-project --force refreshes core but never blanks kimepop.config.js", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-forceupgrade-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");

  const configPath = path.join(root, "kimepop.config.js");
  fs.writeFileSync(
    configPath,
    'module.exports = { actor: { employeeId: { type: "string", index: true } } };\n'
  );
  await inScratch(root, () => generateCommand(undefined, {}));

  const generatedPath = path.join(root, "src", "core", "_generated", "actorSnapshot.js");
  delete require.cache[require.resolve(generatedPath)];
  assert.deepEqual(require(generatedPath).ACTOR_FIELDS, [
    "userId",
    "fullName",
    "email",
    "employeeId",
  ]);

  // This is the documented framework-upgrade procedure
  // (docs/generated-vs-authored.md, docs/UPGRADING.md): re-running
  // create-project with --force over the existing directory to refresh
  // src/core/. It must not revert the declaration that was just made.
  await inScratch(scratch, () => createProject("demo", { force: true }));

  assert.match(
    fs.readFileSync(configPath, "utf8"),
    /employeeId/,
    "kimepop.config.js was overwritten by --force"
  );

  delete require.cache[require.resolve(generatedPath)];
  assert.deepEqual(
    require(generatedPath).ACTOR_FIELDS,
    ["userId", "fullName", "email", "employeeId"],
    "the derived actor snapshot reverted after --force"
  );
});

test("add-sub-module picks up a kimepop.config.js edit like add-module does", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-subcfg-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("asset", { fields: "name:string!" }));

  fs.writeFileSync(
    path.join(root, "kimepop.config.js"),
    'module.exports = { actor: { office: { type: "string", index: true } } };\n'
  );

  // The config was edited after the parent module exists — a sub-module
  // added now must not generate against a stale actor snapshot.
  await inScratch(root, () =>
    addSubModule("asset", "disposal", { fields: "method:enum(auction)!" })
  );

  const generatedPath = path.join(root, "src", "core", "_generated", "actorSnapshot.js");
  delete require.cache[require.resolve(generatedPath)];
  assert.deepEqual(require(generatedPath).ACTOR_FIELDS, [
    "userId",
    "fullName",
    "email",
    "office",
  ]);
});

test("a sub-module spec without a parent field is refused before anything is written", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-parent-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("project", { fields: "name:string!" }));

  const subDir = path.join(root, "src", "modules", "project", "milestone");
  fs.mkdirSync(subDir, { recursive: true });
  fs.writeFileSync(
    path.join(subDir, "milestone.spec.js"),
    'module.exports = { name: "milestone", fields: { title: { type: "string" } } };\n'
  );

  await assert.rejects(
    inScratch(root, () => generateCommand("project/milestone")),
    /milestone\.spec\.js is a sub-module of project and must declare one field with parent: true \(e\.g\. project: \{ type: "string", required: true, parent: true \}\)\./
  );
  assert.deepEqual(fs.readdirSync(subDir), ["milestone.spec.js"], "files were written before the spec was refused");
});

test("parent: true in a top-level module spec is refused", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-toplevel-parent-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  const moduleDir = path.join(root, "src", "modules", "project");
  fs.mkdirSync(moduleDir, { recursive: true });
  fs.writeFileSync(
    path.join(moduleDir, "project.spec.js"),
    'module.exports = { name: "project", fields: { owner: { type: "string", parent: true } } };\n'
  );

  await assert.rejects(
    inScratch(root, () => generateCommand("project")),
    /parent: true is only valid in a sub-module spec\./
  );
  assert.deepEqual(fs.readdirSync(moduleDir), ["project.spec.js"]);
});

test("add-sub-module writes the parent field and a plural route path; generate works per sub-module and for the tree", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-subroute-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () =>
    addModule("project", { fields: "name:string!", statuses: "draft,active,archived" })
  );
  await inScratch(root, () =>
    addSubModule("project", "milestone", { fields: "title:string!", statuses: "planned,done,archived" })
  );

  const subDir = path.join(root, "src", "modules", "project", "milestone");
  const specPath = path.join(subDir, "milestone.spec.js");
  delete require.cache[require.resolve(specPath)];
  const written = require(specPath);
  assert.equal(written.basePath, "milestones");
  assert.deepEqual(Object.keys(written.fields), ["project", "title"]);
  assert.equal(written.fields.project.parent, true);
  assert.equal(written.fields.project.index, true);
  assert.equal(written.fields.project.required, true);

  const swaggerPath = path.join(subDir, "_generated", "milestone.swagger.js");
  const swagger = fs.readFileSync(swaggerPath, "utf8");
  assert.match(swagger, /\/api\/v1\/projects\/milestones\/\{milestoneId\}\/status:/);
  assert.match(swagger, /operationId: changeMilestoneStatus/);

  fs.rmSync(swaggerPath);
  await inScratch(root, () => generateCommand("project/milestone"));
  assert.equal(fs.readFileSync(swaggerPath, "utf8"), swagger);

  fs.rmSync(swaggerPath);
  await inScratch(root, () => generateCommand());
  assert.equal(fs.readFileSync(swaggerPath, "utf8"), swagger);
});

test("sub-module routes are reachable under the parent and not swallowed by /:id", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-sub-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("project", { fields: "name:string!" }));
  await inScratch(root, () => addSubModule("project", "milestone", { fields: "title:string!" }));

  // Build the generated module for real — express and supertest are this
  // package's devDependencies; mongoose and pino (runtime-only, never a
  // generator dependency) are stubbed — and check what the router does.
  const built = withGeneratedRuntime(() =>
    require(path.join(root, "src/modules/project/index.js"))({
      makeControllerCallback: (controller) => (_req, res) => res.json({ controller: keyOf(controller) }),
      authenticate: (req, _res, next) => { req.user = { userId: "u1", permissions: ["*"] }; next(); },
      eventsHandler: { subscribe() {}, publish() {} },
    })
  );
  const keys = new Map([
    ...Object.entries(built.controllers),
    ...Object.entries(built.subModules.milestone.controllers),
  ].map(([key, fn]) => [fn, key]));
  function keyOf(controller) { return keys.get(controller); }

  const layers = built.routes.stack;
  assert.equal(layers.length, 2, "an outer router: sub-modules, then the module's own routes");
  assert.ok(
    layers[0].regexp.test("/milestones") && !layers[0].regexp.test("/prj_1"),
    "the sub-module router is registered first"
  );

  const request = require("supertest");
  const app = require("express")().use(built.routes);
  assert.deepEqual((await request(app).get("/milestones")).body, { controller: "listMilestones" });
  assert.deepEqual((await request(app).get("/milestones/ms_1")).body, { controller: "findMilestone" });
  assert.deepEqual((await request(app).get("/prj_1")).body, { controller: "findProject" });

  const spec = require(path.join(root, "src/modules/project/milestone/milestone.spec.js"));
  assert.equal(spec.basePath, "milestones");
  assert.equal(spec.fields.project.parent, true);
});

test("generate accepts a nested module path", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-nested-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("project", { fields: "name:string!" }));
  await inScratch(root, () => addSubModule("project", "milestone", { fields: "title:string!" }));
  const target = path.join(root, "src/modules/project/milestone/_generated/validators.js");
  fs.writeFileSync(target, "stale");
  await inScratch(root, () => generateCommand("project/milestone", {}));
  assert.notEqual(fs.readFileSync(target, "utf8"), "stale");
});

test("a project carries an agent guide and a current spec reference", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-guide-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  assert.match(fs.readFileSync(path.join(root, "AGENTS.md"), "utf8"), /_generated/);
  assert.equal(fs.readFileSync(path.join(root, "CLAUDE.md"), "utf8"), "@AGENTS.md\n");
  const ref = fs.readFileSync(path.join(root, "docs/_generated/KIMEPOP.md"), "utf8");
  for (const word of ["managedStatuses", "updatable", "parent", "changeStatus", "inputOnly"]) {
    assert.match(ref, new RegExp(word));
  }
});

test("an untouched README follows the spec; an edited one is left alone", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-readme-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("asset", { fields: "name:string!", statuses: "draft,active" }));
  const specPath = path.join(root, "src/modules/asset/asset.spec.js");
  const original = fs.readFileSync(specPath, "utf8");
  const renamed = original.replace(/"active"/g, '"inService"');
  assert.notEqual(renamed, original, "the spec must actually change");
  fs.writeFileSync(specPath, renamed);
  await inScratch(root, () => generateCommand("asset", {}));
  const readme = path.join(root, "src/modules/asset/README.md");
  assert.match(fs.readFileSync(readme, "utf8"), /`inService`/);
  fs.appendFileSync(readme, "\nMy notes.\n");
  const relived = fs.readFileSync(specPath, "utf8").replace(/"inService"/g, '"live"');
  fs.writeFileSync(specPath, relived);
  await inScratch(root, () => generateCommand("asset", {}));
  assert.match(fs.readFileSync(readme, "utf8"), /My notes\./);
  assert.doesNotMatch(fs.readFileSync(readme, "utf8"), /`live`/);
  // The derived files did follow the spec, so the README was skipped by choice.
  assert.match(fs.readFileSync(path.join(root, "src/modules/asset/docs/API.md"), "utf8"), /live/);
});

test("project state records authored files and is not gitignored", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-state-e2e-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("asset", { fields: "name:string!" }));
  const state = JSON.parse(fs.readFileSync(path.join(root, ".kimepop/state.json"), "utf8"));
  for (const rel of [
    "src/modules/asset/README.md",
    "src/modules/asset/policies/asset.policy.js",
    "src/modules/asset/use-cases/createAsset.js",
    "AGENTS.md",
  ]) {
    assert.ok(state.authored[rel], `${rel} should be recorded`);
  }
  assert.ok(!Object.keys(state.authored).some((k) => k.includes("\\") || k.includes("_generated")));
  assert.doesNotMatch(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), /kimepop/);
});

test("a dry run records no state", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-state-dry-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  const before = fs.readFileSync(path.join(root, ".kimepop/state.json"), "utf8");
  await inScratch(root, () => addModule("asset", { fields: "name:string!", dryRun: true }));
  assert.equal(fs.readFileSync(path.join(root, ".kimepop/state.json"), "utf8"), before);
});

test("the swagger schemas template parses as YAML-safe", () => {
  const src = fs.readFileSync(path.join(__dirname, "../templates/project/src/docs/swagger.schemas.js.ejs"), "utf8");
  assert.match(src, /data: \{ description: "Result payload \(object, array, or scalar\)\." \}/);
});

test("customActions uses: generate resolves the used module and writes the registry, or refuses a missing one", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-uses-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("sale", { fields: "total:number!" }));
  await inScratch(root, () =>
    addModule("invoice", { fields: "number:string!", statuses: "draft,cancelled,archived" })
  );

  const moduleDir = path.join(root, "src", "modules", "invoice");
  const specPath = path.join(moduleDir, "invoice.spec.js");
  const original = fs.readFileSync(specPath, "utf8");
  const withActions = (uses) =>
    original.replace(
      "module.exports = {",
      `module.exports = {\n  customActions: { cancel: { from: ["draft"], to: "cancelled", input: { reason: "string!" }, uses: ${JSON.stringify(uses)}, event: "CANCELLED" } },`
    );

  fs.writeFileSync(specPath, withActions(["sale"]));
  await inScratch(root, () => generateCommand("invoice", {}));
  const registry = fs.readFileSync(path.join(moduleDir, "_generated", "actions.js"), "utf8");
  assert.match(registry, /get saleRepository\(\) \{ return require\("\.\.\/\.\.\/sale\/repositories"\)\.saleRepository; \}/);
  assert.match(registry, /key: "cancelInvoice"/);
  new vm.Script(registry);

  // A module without custom actions gets a registry carrying only the
  // built-in lookup (design §2).
  const saleRegistry = fs.readFileSync(
    path.join(root, "src", "modules", "sale", "_generated", "actions.js"),
    "utf8"
  );
  assert.match(saleRegistry, /key: "lookupSales", name: "lookup"/);
  assert.doesNotMatch(saleRegistry, /DEFINITIONS/);

  fs.writeFileSync(specPath, withActions(["nope"]));
  await assert.rejects(
    inScratch(root, () => generateCommand("invoice", {})),
    /uses "nope", which has no module spec/
  );
});

test("customActions uses: two used modules that inject the same names are refused", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-uses-clash-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("task", { fields: "title:string!" }));
  await inScratch(root, () => addModule("project", { fields: "name:string!" }));
  await inScratch(root, () => addSubModule("project", "task", { fields: "title:string!" }));
  await inScratch(root, () =>
    addModule("invoice", { fields: "number:string!", statuses: "draft,cancelled,archived" })
  );

  const specPath = path.join(root, "src", "modules", "invoice", "invoice.spec.js");
  fs.writeFileSync(
    specPath,
    fs.readFileSync(specPath, "utf8").replace(
      "module.exports = {",
      'module.exports = {\n  customActions: { cancel: { from: ["draft"], to: "cancelled", uses: ["task", "project/task"], event: "CANCELLED" } },'
    )
  );
  await assert.rejects(
    inScratch(root, () => generateCommand("invoice", {})),
    /uses "task" and "project\/task", which both inject taskRepository, taskServices and taskActions/
  );
});

test("custom actions: authored files are written once, routed, and the record use case runs", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-actions-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("sale", { fields: "total:number!" }));
  await inScratch(root, () =>
    addModule("invoice", {
      domain: "billing",
      fields: "number:string!,issuedOn:date,cancelReason:string",
      statuses: "draft,issued,cancelled,archived",
    })
  );

  const moduleDir = path.join(root, "src", "modules", "invoice");
  const specPath = path.join(moduleDir, "invoice.spec.js");
  fs.writeFileSync(
    specPath,
    fs.readFileSync(specPath, "utf8").replace(
      "module.exports = {",
      `module.exports = {
  customActions: {
    issue: { from: ["draft"], to: "issued", set: { issuedOn: "now" }, event: "ISSUED" },
    cancel: { from: ["draft", "issued"], to: "cancelled", input: { reason: "string!" }, set: { cancelReason: "input.reason" }, uses: ["sale"], transaction: true, event: "CANCELLED" },
    eligible: { target: "query", input: { periodFrom: "date!" } },
  },`
    )
  );
  await inScratch(root, () => generateCommand("invoice", {}));

  const rel = (p) => path.join("src", "modules", "invoice", p);
  const state = JSON.parse(fs.readFileSync(path.join(root, ".kimepop", "state.json"), "utf8"));
  const recorded = JSON.stringify(state);
  for (const p of ["actions/issue/issue.hook.js", "actions/issue/issueInvoice.js", "actions/issue/issueInvoiceController.js", "actions/cancel/cancelInvoice.js", "actions/eligible/eligible.hook.js"]) {
    const file = path.join(root, rel(p));
    assert.ok(fs.existsSync(file), p);
    new vm.Script(fs.readFileSync(file, "utf8"), { filename: file });
    assert.ok(recorded.includes(rel(p)), `${p} is not recorded in state.json`);
  }

  const routes = fs.readFileSync(path.join(moduleDir, "routes", "invoiceRoutes.js"), "utf8");
  assert.match(routes, /actions: actionRoutes/);
  assert.match(routes, /controllers: \{ \.\.\.controllers, \.\.\.actionControllers \}/);
  assert.match(routes, /require\("\.\.\/_generated\/actions"\)/);

  // An edited hook survives regeneration.
  const hookPath = path.join(moduleDir, "actions", "issue", "issue.hook.js");
  fs.appendFileSync(hookPath, "\n// my business logic\n");
  await inScratch(root, () => generateCommand("invoice", {}));
  assert.match(fs.readFileSync(hookPath, "utf8"), /my business logic/);

  // Run the generated record use case against core with in-memory fakes.
  const buildMakeEntity = require("../templates/core/builders/buildMakeEntity");
  const { enforcePolicy } = require("../templates/core/utils/policy");
  const { applyActionSet } = require("../templates/core/utils/actionSet");
  const { makeEvent } = require("../templates/core/events/eventEnvelope");
  const { BusinessRuleError, ValidationError } = require("../templates/core/builders/errors/types");
  const now = new Date("2026-09-17T10:00:00Z");
  const clock = { now: () => now };
  const makeInvoice = buildMakeEntity({
    ID: { createID: () => "generated" },
    clock,
    entityName: "invoice",
    statuses: ["draft", "issued", "cancelled", "archived"],
  });

  const store = new Map([
    ["i1", { invoiceId: "i1", number: "1", status: "draft", version: 3, isArchived: false, metadata: {} }],
    ["i2", { invoiceId: "i2", number: "2", status: "cancelled", version: 1, isArchived: false, metadata: {} }],
  ]);
  const log = [];
  const invoiceRepository = {
    async findById(id) {
      return { ...store.get(id) };
    },
    async updateById(id, changes, { expectedVersion }) {
      assert.equal(store.get(id).version, expectedVersion);
      log.push("write");
      store.set(id, { ...changes });
      return { ...changes };
    },
  };
  const published = [];
  const run = require(path.join(moduleDir, "actions", "issue", "issueInvoice.js"))({
    invoiceRepository,
    makeInvoice,
    InvoiceEvents: { ISSUED: "BILLING_INVOICE_ISSUED" },
    assertCanAccessInvoice: () => true,
    enforcePolicy,
    eventsHandler: { publish: (name, event) => { log.push("publish"); published.push([name, event]); } },
    makeEvent,
    applyActionSet,
    clock,
    handleServiceError: (error) => { throw error; },
    BusinessRuleError,
    ValidationError,
    hook: async () => undefined,
  });

  const actor = { userId: "u1", fullName: "U", email: "u@x" };
  const { data } = await run({ invoiceId: "i1", actor, input: {} });
  assert.equal(data.status, "issued");
  assert.equal(data.issuedOn, now);
  assert.equal(data.version, 4, "version moves exactly once");
  assert.deepEqual(log, ["write", "publish"]);
  assert.equal(published.length, 1);
  assert.equal(published[0][0], "BILLING_INVOICE_ISSUED");
  assert.equal(published[0][1].entity.status, "issued");

  await assert.rejects(run({ invoiceId: "i2", actor, input: {} }), (error) => {
    assert.ok(error instanceof BusinessRuleError);
    assert.match(error.message, /requires status draft/);
    return true;
  });
});

/* ---------- custom actions: generated use cases at runtime ---------- */

/**
 * Writes the generated action files for an invoice spec to a scratch
 * directory and returns a loader that builds a use case with in-memory fakes
 * and the real core entity, policy, action-set and event envelope.
 */
function actionRuntime(t, customActions) {
  const { actionFileList } = require("../generators/actionFiles");
  const { normalizeSpec } = require("../utils/spec");
  const buildMakeEntity = require("../templates/core/builders/buildMakeEntity");
  const { enforcePolicy } = require("../templates/core/utils/policy");
  const { applyActionSet } = require("../templates/core/utils/actionSet");
  const { makeEvent } = require("../templates/core/events/eventEnvelope");
  const { BusinessRuleError, ValidationError } = require("../templates/core/builders/errors/types");

  const statuses = ["draft", "issued", "cancelled", "archived"];
  const spec = {
    ...normalizeSpec({
      name: "invoice", domain: "billing",
      fields: { number: "string!", issuedOn: "date", cancelReason: "string", note: "string" },
      statuses, customActions,
    }),
    usesSpecs: {},
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-action-runtime-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, src] of actionFileList(spec)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), src);
  }

  const now = new Date("2026-09-17T10:00:00Z");
  const clock = { now: () => now };
  const log = [];
  const published = [];
  const store = new Map([["i1", { invoiceId: "i1", number: "1", status: "draft", version: 2, isArchived: false, metadata: {} }]]);
  const sessions = [];
  // The session withTransaction hands to work; an object, as a real one is.
  const txSession = { id: "fake-session" };
  const deps = {
    invoiceRepository: {
      async findById(id, opts = {}) { sessions.push(["find", opts.session ?? null]); return { ...store.get(id) }; },
      async updateById(id, changes, opts) {
        sessions.push(["update", opts.session ?? null]);
        assert.equal(store.get(id).version, opts.expectedVersion);
        log.push("write");
        store.set(id, { ...changes });
        return { ...changes };
      },
    },
    makeInvoice: buildMakeEntity({ ID: { createID: () => "new" }, clock, entityName: "invoice", statuses }),
    InvoiceEvents: Object.fromEntries(spec.customActions.filter((a) => a.event).map((a) => [a.event, a.eventName])),
    assertCanAccessInvoice: () => true,
    enforcePolicy,
    eventsHandler: { publish: (name, event) => { log.push(`publish ${name}`); published.push(event); } },
    makeEvent,
    applyActionSet,
    clock,
    handleServiceError: (error) => { throw error; },
    BusinessRuleError,
    ValidationError,
    mongoose: { fake: true },
    async withTransaction(mongoose, work) {
      assert.deepEqual(mongoose, { fake: true });
      log.push("begin");
      const outcome = await work(txSession);
      log.push("commit");
      return outcome;
    },
  };
  const load = (name, key, hook) => require(path.join(dir, "actions", name, `${key}.js`))({ ...deps, hook });
  const actor = { userId: "u1", fullName: "U", email: "u@x" };
  return { load, log, published, store, sessions, actor, now, txSession };
}

test("custom actions: a hook cannot move status or archive fields through changes", async (t) => {
  const rt = actionRuntime(t, { annotate: { event: "ANNOTATED" }, issue: { from: ["draft"], to: "issued", event: "ISSUED" } });

  for (const changes of [{ status: "issued" }, { isArchived: true }, { archiveReason: "x", note: "n" }]) {
    const run = rt.load("annotate", "annotateInvoice", async () => ({ changes }));
    await assert.rejects(run({ invoiceId: "i1", actor: rt.actor }), (error) => {
      assert.ok(!(error instanceof require("../templates/core/builders/errors/types").BusinessRuleError), "a hook bug is a 500, not a 422");
      assert.match(error.message, new RegExp(`annotate hook returned ${Object.keys(changes)[0]}`));
      return true;
    });
  }
  assert.deepEqual(rt.log, [], "nothing was written or published");
  assert.equal(rt.store.get("i1").status, "draft");

  // A legitimate change set still lands, with the status left where it was.
  const annotate = rt.load("annotate", "annotateInvoice", async () => ({ changes: { note: "checked" }, meta: { by: "hook" } }));
  const { data, meta } = await annotate({ invoiceId: "i1", actor: rt.actor });
  assert.equal(data.note, "checked");
  assert.equal(data.status, "draft");
  assert.equal(data.version, 3);
  assert.deepEqual(meta, { by: "hook" });

  // Status returned beside changes still moves it.
  const issue = rt.load("issue", "issueInvoice", async () => ({ status: "issued", changes: { note: "sent" } }));
  const issued = await issue({ invoiceId: "i1", actor: rt.actor });
  assert.equal(issued.data.status, "issued");
  assert.equal(issued.data.version, 4);
});

test("custom actions: a hook event without a name is refused before anything is written", async (t) => {
  const rt = actionRuntime(t, { annotate: { event: "ANNOTATED" }, close: { target: "collection", event: "CLOSED" } });
  const record = rt.load("annotate", "annotateInvoice", async () => ({ events: [{ entity: null }] }));
  await assert.rejects(record({ invoiceId: "i1", actor: rt.actor }), /annotate hook returned an event without a name/);
  const collection = rt.load("close", "closeInvoice", async () => ({ data: [], events: [{ name: "" }] }));
  await assert.rejects(collection({ actor: rt.actor }), /close hook returned an event without a name/);
  assert.deepEqual(rt.log, []);
});

test("custom actions: a transactional record action runs in the session and publishes after commit", async (t) => {
  const rt = actionRuntime(t, {
    cancel: { from: ["draft", "issued"], to: "cancelled", input: { reason: "string!" }, set: { cancelReason: "input.reason" }, transaction: true, event: "CANCELLED" },
  });
  let hookSession;
  const run = rt.load("cancel", "cancelInvoice", async ({ session }) => {
    hookSession = session;
    return { events: [{ name: "BILLING_SALE_RELEASED", metadata: { saleId: "s1" } }] };
  });
  const { data } = await run({ invoiceId: "i1", actor: rt.actor, input: { reason: "duplicate" } });
  assert.equal(data.status, "cancelled");
  assert.equal(data.cancelReason, "duplicate");
  assert.equal(data.metadata.lastStatusReason, "duplicate");
  assert.equal(data.version, 3);
  assert.equal(hookSession, rt.txSession);
  assert.deepEqual(rt.sessions, [["find", rt.txSession], ["update", rt.txSession]]);
  assert.deepEqual(rt.log, ["begin", "write", "commit", "publish BILLING_INVOICE_CANCELLED", "publish BILLING_SALE_RELEASED"]);
  assert.equal(rt.published[1].entity.invoiceId, "i1", "a hook event defaults to the updated record");

  // A throwing hook publishes nothing.
  rt.log.length = 0;
  rt.store.set("i2", { invoiceId: "i2", number: "2", status: "draft", version: 1, isArchived: false, metadata: {} });
  const failing = rt.load("cancel", "cancelInvoice", async () => { throw new Error("sale service down"); });
  await assert.rejects(failing({ invoiceId: "i2", actor: rt.actor, input: { reason: "x" } }), /sale service down/);
  assert.deepEqual(rt.log, ["begin"]);
  assert.equal(rt.store.get("i2").status, "draft");
});

test("custom actions: collection use cases return the hook result and publish after, plain and transactional", async (t) => {
  const rt = actionRuntime(t, {
    close: { target: "collection", event: "CLOSED" },
    closeAll: { target: "collection", transaction: true, event: "ALL_CLOSED" },
  });

  let seen;
  const close = rt.load("close", "closeInvoice", async (ctx) => {
    seen = ctx;
    rt.log.push("hook");
    return { data: [{ invoiceId: "i1" }], meta: { closed: 1 }, events: [{ name: "BILLING_INVOICE_NOTIFIED" }] };
  });
  const plain = await close({ actor: rt.actor, input: { period: "q3" }, correlationId: "c1" });
  assert.deepEqual(plain, { data: [{ invoiceId: "i1" }], meta: { closed: 1 } });
  assert.equal(seen.session, null);
  assert.deepEqual(seen.input, { period: "q3" });
  assert.deepEqual(rt.log, ["hook", "publish BILLING_INVOICE_CLOSED", "publish BILLING_INVOICE_NOTIFIED"]);
  assert.equal(rt.published[0].entity, null);
  assert.deepEqual(rt.published[0].metadata, { closed: 1 });
  assert.equal(rt.published[0].correlationId, "c1");

  rt.log.length = 0;
  rt.published.length = 0;
  const closeAll = rt.load("closeAll", "closeAllInvoice", async (ctx) => {
    rt.log.push(`hook ${ctx.session.id}`);
    return { data: { closed: 2 }, events: [{ name: "BILLING_INVOICE_NOTIFIED", metadata: { n: 2 } }] };
  });
  const tx = await closeAll({ actor: rt.actor });
  assert.deepEqual(tx, { data: { closed: 2 }, meta: undefined });
  assert.deepEqual(rt.log, ["begin", "hook fake-session", "commit", "publish BILLING_INVOICE_ALL_CLOSED", "publish BILLING_INVOICE_NOTIFIED"]);
  assert.deepEqual(rt.published[1].metadata, { n: 2 });
});

test("custom actions: called with a caller's session, record and collection actions write in it and queue their events", async (t) => {
  const rt = actionRuntime(t, {
    issue: { from: ["draft"], to: "issued", event: "ISSUED" },
    close: { target: "collection", event: "CLOSED" },
    closeAll: { target: "collection", transaction: true, event: "ALL_CLOSED" },
  });
  // A kimepop transactional action sets pendingEvents before its work runs.
  const callerSession = { id: "caller", pendingEvents: [] };
  let hookSession;
  const issue = rt.load("issue", "issueInvoice", async ({ session }) => { hookSession = session; });
  const { data } = await issue({ invoiceId: "i1", actor: rt.actor, session: callerSession });
  assert.equal(data.status, "issued");
  assert.equal(hookSession, callerSession);
  assert.deepEqual(rt.sessions, [["find", callerSession], ["update", callerSession]]);
  assert.deepEqual(rt.log, ["write"], "nothing is published and no transaction of its own is started");
  assert.deepEqual(callerSession.pendingEvents.map((e) => e.eventName), ["BILLING_INVOICE_ISSUED"]);

  const close = rt.load("close", "closeInvoice", async ({ session }) => ({ data: session.id, events: [{ name: "BILLING_INVOICE_NOTIFIED" }] }));
  assert.deepEqual(await close({ actor: rt.actor, session: callerSession }), { data: "caller", meta: undefined });
  // A transactional action handed a session runs in it rather than opening another.
  const closeAll = rt.load("closeAll", "closeAllInvoice", async ({ session }) => ({ data: session.id }));
  assert.deepEqual(await closeAll({ actor: rt.actor, session: callerSession }), { data: "caller", meta: undefined });
  assert.deepEqual(rt.log, ["write"]);
  assert.deepEqual(
    callerSession.pendingEvents.map((e) => e.eventName),
    ["BILLING_INVOICE_ISSUED", "BILLING_INVOICE_CLOSED", "BILLING_INVOICE_NOTIFIED", "BILLING_INVOICE_ALL_CLOSED"]
  );

  // Without a session, behaviour is unchanged: publish straight after the write.
  rt.log.length = 0;
  rt.store.set("i3", { invoiceId: "i3", number: "3", status: "draft", version: 1, isArchived: false, metadata: {} });
  await issue({ invoiceId: "i3", actor: rt.actor });
  assert.deepEqual(rt.log, ["write", "publish BILLING_INVOICE_ISSUED"]);
});

test("custom actions: a transactional action publishes the events of actions it called only after commit, and none when it fails", async (t) => {
  const rt = actionRuntime(t, {
    issue: { from: ["draft"], to: "issued", event: "ISSUED" },
    close: { target: "collection", event: "CLOSED" },
    cancel: { from: ["draft", "issued"], to: "cancelled", input: { reason: "string!" }, transaction: true, event: "CANCELLED" },
  });
  rt.store.set("i2", { invoiceId: "i2", number: "2", status: "draft", version: 1, isArchived: false, metadata: {} });
  const issue = rt.load("issue", "issueInvoice", async () => undefined);
  const close = rt.load("close", "closeInvoice", async () => ({ data: null }));
  const cancel = rt.load("cancel", "cancelInvoice", async ({ session, actor }) => {
    await issue({ invoiceId: "i2", actor, session });
    await close({ actor, input: {}, session });
  });

  await cancel({ invoiceId: "i1", actor: rt.actor, input: { reason: "dup" } });
  assert.deepEqual(rt.log, [
    "begin", "write", "write", "commit",
    "publish BILLING_INVOICE_CANCELLED", "publish BILLING_INVOICE_ISSUED", "publish BILLING_INVOICE_CLOSED",
  ]);
  assert.equal(rt.published[1].entity.invoiceId, "i2");

  rt.log.length = 0;
  rt.store.set("i4", { invoiceId: "i4", number: "4", status: "draft", version: 1, isArchived: false, metadata: {} });
  rt.store.set("i5", { invoiceId: "i5", number: "5", status: "draft", version: 1, isArchived: false, metadata: {} });
  const failing = rt.load("cancel", "cancelInvoice", async ({ session, actor }) => {
    await issue({ invoiceId: "i5", actor, session });
    throw new Error("refund gateway refused");
  });
  await assert.rejects(failing({ invoiceId: "i4", actor: rt.actor, input: { reason: "x" } }), /refund gateway refused/);
  assert.deepEqual(rt.log, ["begin", "write"], "nothing is published when the outer action fails");
});

test("custom actions: actionServices validates input before running; controllers run the validated use case directly", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-action-services-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () =>
    addModule("invoice", { fields: "number:string!,cancelReason:string", statuses: "draft,cancelled,archived" })
  );
  const moduleDir = path.join(root, "src", "modules", "invoice");
  const specPath = path.join(moduleDir, "invoice.spec.js");
  fs.writeFileSync(
    specPath,
    fs.readFileSync(specPath, "utf8").replace(
      "module.exports = {",
      `module.exports = {
  customActions: {
    cancel: { from: ["draft"], to: "cancelled", input: { reason: "string!", amount: "number" }, event: "CANCELLED" },
    close: { target: "collection", input: { period: "string!" }, event: "CLOSED" },
    eligible: { target: "query", input: { periodFrom: "date!" } },
  },`
    )
  );
  await inScratch(root, () => generateCommand("invoice", {}));

  // Replace each authored use case with one that records how it was called.
  const calls = [];
  globalThis.__kimepopActionCalls = calls;
  t.after(() => { delete globalThis.__kimepopActionCalls; });
  for (const [name, key] of [["cancel", "cancelInvoice"], ["close", "closeInvoice"], ["eligible", "eligibleInvoice"]]) {
    fs.writeFileSync(
      path.join(moduleDir, "actions", name, `${key}.js`),
      `module.exports = () => async (args) => { globalThis.__kimepopActionCalls.push([${JSON.stringify(key)}, args]); return { data: args.input }; };\n`
    );
  }
  const { actionServices, actionControllers } = withGeneratedRuntime(() =>
    require(path.join(moduleDir, "_generated", "actions.js"))
  );
  const { ValidationError } = withGeneratedRuntime(() => require(path.join(root, "src", "core")));
  const actor = { userId: "u1" };
  const session = { id: "s" };

  const isValidationError = (error) => error instanceof ValidationError;
  await assert.rejects(actionServices.cancelInvoice({ invoiceId: "i1", actor, input: {} }), isValidationError);
  await assert.rejects(actionServices.cancelInvoice({ actor, input: { reason: "x" } }), isValidationError);
  await assert.rejects(actionServices.closeInvoice({ actor, input: {} }), isValidationError);
  await assert.rejects(actionServices.eligibleInvoice({ actor }), isValidationError);
  assert.deepEqual(calls, [], "no use case runs on invalid input");

  await actionServices.cancelInvoice({ invoiceId: "i1", actor, session, input: { reason: " dup ", amount: "5", junk: 1 } });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1].input, { reason: "dup", amount: 5 });
  assert.equal(calls[0][1].invoiceId, "i1");
  assert.equal(calls[0][1].actor, actor);
  assert.equal(calls[0][1].session, session);

  await actionServices.closeInvoice({ actor, session, input: { period: "q3", junk: 1 } });
  assert.deepEqual(calls[1], ["closeInvoice", { actor, session, input: { period: "q3" } }]);

  const response = await actionControllers.cancelInvoice({
    params: { invoiceId: "i2" }, body: { reason: "late" }, user: actor, correlationId: "c1",
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(calls[2], ["cancelInvoice", { invoiceId: "i2", actor, input: { reason: "late" }, correlationId: "c1" }]);
});

test("custom actions: an action with a reason input publishes its event with that reason", async (t) => {
  const rt = actionRuntime(t, {
    cancel: { from: ["draft"], to: "cancelled", input: { reason: "string!" }, event: "CANCELLED" },
    close: { target: "collection", input: { reason: "string" }, event: "CLOSED" },
    issue: { from: ["draft"], to: "issued", event: "ISSUED" },
  });
  rt.store.set("i2", { invoiceId: "i2", number: "2", status: "draft", version: 1, isArchived: false, metadata: {} });
  await rt.load("cancel", "cancelInvoice", async () => ({ events: [{ name: "BILLING_SALE_RELEASED" }] }))({ invoiceId: "i1", actor: rt.actor, input: { reason: "duplicate" } });
  await rt.load("close", "closeInvoice", async () => ({ data: null }))({ actor: rt.actor, input: { reason: "quarter end" } });
  await rt.load("issue", "issueInvoice", async () => undefined)({ invoiceId: "i2", actor: rt.actor, input: { reason: "ignored" } });
  assert.deepEqual(rt.published.map((e) => [e.eventName, e.reason]), [
    ["BILLING_INVOICE_CANCELLED", "duplicate"],
    ["BILLING_SALE_RELEASED", null],
    ["BILLING_INVOICE_CLOSED", "quarter end"],
    ["BILLING_INVOICE_ISSUED", null],
  ]);
});

test("custom actions: a session not opened by a kimepop action is refused before any read or write", async (t) => {
  const rt = actionRuntime(t, {
    issue: { from: ["draft"], to: "issued", event: "ISSUED" },
    close: { target: "collection", event: "CLOSED" },
  });
  let hookRan = false;
  const issue = rt.load("issue", "issueInvoice", async () => { hookRan = true; });
  const close = rt.load("close", "closeInvoice", async () => { hookRan = true; return { data: null }; });
  const foreign = { id: "hand-written" };
  for (const [key, call] of [["issueInvoice", () => issue({ invoiceId: "i1", actor: rt.actor, session: foreign })], ["closeInvoice", () => close({ actor: rt.actor, session: foreign })]]) {
    await assert.rejects(call, (error) => {
      assert.equal(
        error.message,
        `${key} was given a session not opened by a kimepop action; set session.pendingEvents = [] inside the transaction and publish each queued event with eventsHandler.publish(e.eventName, e) after commit`
      );
      return true;
    });
  }
  assert.equal(hookRan, false);
  assert.deepEqual(rt.sessions, [], "nothing was read");
  assert.deepEqual(rt.log, [], "nothing was written or published");
  assert.equal(rt.store.get("i1").status, "draft");

  // A hand-written caller that follows the contract gets the events queued.
  const handWritten = { id: "hand-written", pendingEvents: [] };
  await issue({ invoiceId: "i1", actor: rt.actor, session: handWritten });
  assert.deepEqual(rt.log, ["write"]);
  assert.deepEqual(handWritten.pendingEvents.map((e) => e.eventName), ["BILLING_INVOICE_ISSUED"]);
});

test("custom actions: a queued action puts its own events before those of the actions it called", async (t) => {
  const rt = actionRuntime(t, {
    issue: { from: ["draft"], to: "issued", event: "ISSUED" },
    close: { target: "collection", event: "CLOSED" },
  });
  const issue = rt.load("issue", "issueInvoice", async () => undefined);
  const close = rt.load("close", "closeInvoice", async ({ actor, session }) => {
    await issue({ invoiceId: "i1", actor, session });
    return { data: null, events: [{ name: "BILLING_INVOICE_NOTIFIED" }] };
  });
  const caller = { id: "outer", pendingEvents: [{ eventName: "EARLIER" }] };
  await close({ actor: rt.actor, session: caller });
  assert.deepEqual(caller.pendingEvents.map((e) => e.eventName), [
    "EARLIER", "BILLING_INVOICE_CLOSED", "BILLING_INVOICE_NOTIFIED", "BILLING_INVOICE_ISSUED",
  ]);
});

test("ref fields resolve against the project: targets, copy types and referenced-by", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-refs-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  const modulesDir = path.join(root, "src/modules");
  const writeSpec = (modulePath, spec) => {
    const dir = path.join(modulesDir, ...modulePath.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${spec.name}.spec.js`), `module.exports = ${JSON.stringify(spec, null, 2)};\n`);
  };

  await inScratch(root, () => addModule("client", { fields: "name:string!,tier:enum(gold,silver)" }));
  await inScratch(root, () =>
    addModule("project", { fields: "title:string!,client:ref(client)!", statuses: "draft,active,closed,archived" })
  );
  writeSpec("project", {
    name: "project",
    statuses: ["draft", "active", "closed", "archived"],
    fields: {
      title: "string!",
      client: { type: "ref", to: "client", required: true, copy: { clientName: "name", clientTier: "tier" } },
    },
  });
  await inScratch(root, () => addSubModule("project", "milestone", { fields: "title:string!" }));
  await inScratch(root, () => addModule("task", { fields: "title:string!,project:ref(project)!" }));
  const taskRaw = (fields) => ({ name: "task", fields: { title: "string!", project: { type: "ref", to: "project", required: true, status: ["active"] }, ...fields } });
  writeSpec("task", taskRaw({ milestone: { type: "ref", to: "project/milestone", within: "project" } }));

  const { loadModuleSpec, resolveSpec, resolveProject } = require("../utils/project");
  const project = resolveProject(root);
  const dir = (p) => path.join(modulesDir, ...p.split("/"));

  const task = loadModuleSpec(project, dir("task"));
  assert.equal(task.modulePath, "task");
  assert.deepEqual(Object.keys(task.refTargets).sort(), ["project", "project/milestone"]);
  assert.equal(task.refTargets.project.naming.camelSingular, "project");
  assert.equal(task.refTargets["project/milestone"].modulePath, "project/milestone");

  const projectSpec = loadModuleSpec(project, dir("project"));
  const tier = projectSpec.fields.find((f) => f.name === "clientTier");
  assert.equal(tier.type, "enum");
  assert.deepEqual(tier.values, ["gold", "silver"]);
  const summary = (entries) => entries.map(({ module, field, onDelete }) => ({ module, field, onDelete }));
  assert.deepEqual(summary(projectSpec.referencedBy).sort((a, b) => a.module.localeCompare(b.module)), [
    { module: "project/milestone", field: "project", onDelete: "restrict" },
    { module: "task", field: "project", onDelete: "restrict" },
  ]);
  assert.deepEqual(summary(loadModuleSpec(project, dir("client")).referencedBy), [
    { module: "project", field: "client", onDelete: "restrict" },
  ]);
  assert.equal(loadModuleSpec(project, dir("project/milestone")).refTargets.project.modulePath, "project");

  // References both ways (project <-> task) do not recurse.
  writeSpec("project", {
    name: "project",
    statuses: ["draft", "active", "closed", "archived"],
    fields: { title: "string!", client: "ref(client)!", lead: "ref(task)" },
  });
  assert.deepEqual(summary(loadModuleSpec(project, dir("task")).referencedBy), [
    { module: "project", field: "lead", onDelete: "restrict" },
  ]);

  const refuse = (rawSpec, pattern) =>
    assert.throws(() => resolveSpec({ moduleDir: dir("task"), rawSpec, project }), pattern);
  refuse(taskRaw({ other: "ref(nope)" }), /field "other": to "nope" has no module spec\./);
  refuse(taskRaw({ owner: "objectId(client)" }), /field "owner": objectId cannot point at the kimepop module "client" — use ref\(client\); kimepop ids are strings\./);
  refuse(taskRaw({ client: { type: "ref", to: "client", copy: { x: "missing" } } }), /field "client": copy source "missing" is not a public field of client\./);
  refuse(taskRaw({ client: { type: "ref", to: "project", copy: { x: "clientName" } } }), /copy source "clientName" is not a public field of project\./);
  refuse(taskRaw({ proj: { type: "ref", to: "project", status: ["gone"] } }), /field "proj": status "gone" is not a status of project\./);
  // A non-module objectId ref keeps working.
  assert.doesNotThrow(() => resolveSpec({ moduleDir: dir("task"), rawSpec: taskRaw({ office: "objectId(office)" }), project }));

  // A sub-module whose parent field is named differently cannot satisfy within.
  writeSpec("project/phase", { name: "phase", fields: { owner: { type: "string", parent: true }, title: "string!" } });
  refuse(
    taskRaw({ phase: { type: "ref", to: "project/phase", within: "project" } }),
    /field "phase": within "project" requires project\/phase to have a ref field "project" pointing at project\./
  );

  // Resolved refs name the module they point at; a parent field its parent.
  const milestone = loadModuleSpec(project, dir("project/milestone"));
  assert.equal(milestone.parentField.to, "__parent__");
  assert.equal(milestone.parentField.target, "project");
  assert.equal(milestone.fields.find((f) => f.name === "project").target, "project");
  assert.equal(milestone.refFields[0].target, "project");
  const lead = loadModuleSpec(project, dir("project")).refFields.find((r) => r.name === "lead");
  assert.equal(lead.target, lead.to);

  // An objectId naming a module by its model name, in any case, is refused too.
  writeSpec("alpha", { name: "alpha", fields: { title: "string!" } });
  writeSpec("alpha/step", { name: "step", fields: { alpha: { type: "string", parent: true } } });
  refuse(taskRaw({ step: "objectId(step)" }), /field "step": objectId cannot point at the kimepop module "alpha\/step" — use ref\(alpha\/step\); kimepop ids are strings\./);
  refuse(taskRaw({ owner: "objectId(Client)" }), /field "owner": objectId cannot point at the kimepop module "client" — use ref\(client\)/);

  // A module added after a resolution, on the same project object, is indexed;
  // one whose own `uses` is broken still refers to what it refers to.
  writeSpec("report", {
    name: "report",
    statuses: ["draft", "sent"],
    fields: { client: "ref(client)" },
    customActions: { send: { from: ["draft"], to: "sent", uses: ["missing"], event: "SENT" } },
  });
  assert.throws(() => loadModuleSpec(project, dir("report")), /uses "missing", which has no module spec/);
  assert.deepEqual(summary(loadModuleSpec(project, dir("client")).referencedBy).map((e) => e.module).sort(), ["project", "report"]);
});

test("resolving every module normalises each spec a bounded number of times", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-refs-cost-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  const modulesDir = path.join(root, "src/modules");
  const writeSpec = (modulePath, spec) => {
    const dir = path.join(modulesDir, ...modulePath.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${spec.name}.spec.js`), `module.exports = ${JSON.stringify(spec)};\n`);
  };
  const names = ["client", "vendor", "office", "product", "order", "invoice", "payment", "shipment", "ticket", "asset", "site", "contract"];
  names.forEach((name, i) =>
    writeSpec(name, {
      name,
      statuses: ["draft", "active"],
      fields: { name: "string!", ...(i ? { owner: { type: "ref", to: names[i - 1], copy: { [`owner${i}Name`]: "name" } } } : {}) },
    })
  );
  for (const [parent, sub] of [["order", "line"], ["invoice", "item"], ["asset", "repair"]]) {
    writeSpec(`${parent}/${sub}`, { name: sub, fields: { [parent]: { type: "string", parent: true }, title: "string!" } });
  }

  const specModule = require("../utils/spec");
  const { loadModuleSpec, resolveProject, discoverSpecModules } = require("../utils/project");
  const project = resolveProject(root);
  const modules = discoverSpecModules(modulesDir);
  assert.equal(modules.length, 15);

  const original = specModule.normalizeSpec;
  let calls = 0;
  specModule.normalizeSpec = (...args) => { calls += 1; return original(...args); };
  t.after(() => { specModule.normalizeSpec = original; });

  for (const modulePath of modules) {
    loadModuleSpec(project, path.join(modulesDir, ...modulePath.split("/")));
  }
  assert.ok(calls <= 3 * modules.length, `normalizeSpec ran ${calls} times for ${modules.length} modules`);
});

test("a spec written into an existing spec-less folder is never hidden by the spec cache", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-refs-stale-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  const modulesDir = path.join(root, "src/modules");
  const write = (modulePath, spec) =>
    fs.writeFileSync(
      path.join(modulesDir, ...modulePath.split("/"), `${spec.name}.spec.js`),
      `module.exports = ${JSON.stringify(spec)};\n`
    );
  fs.mkdirSync(path.join(modulesDir, "client"));
  write("client", { name: "client", fields: { name: "string!" } });
  fs.mkdirSync(path.join(modulesDir, "gadget"));
  fs.mkdirSync(path.join(modulesDir, "client", "contact"));

  const { loadModuleSpec, collectModuleSpecs, resolveProject } = require("../utils/project");
  const project = resolveProject(root);
  const client = loadModuleSpec(project, path.join(modulesDir, "client"));
  assert.deepEqual(client.referencedBy, []);
  assert.ok(Object.isFrozen(client.fields[0]), "cached normalised fields are frozen");

  write("gadget", { name: "gadget", fields: { client: "ref(client)" } });
  write("client/contact", { name: "contact", fields: { client: { type: "string", parent: true } } });
  assert.deepEqual(collectModuleSpecs(project).map((s) => s.modulePath).sort(), ["client", "client/contact", "gadget"]);
  assert.deepEqual(
    loadModuleSpec(project, path.join(modulesDir, "client")).referencedBy.map((e) => e.module).sort(),
    ["client/contact", "gadget"]
  );
});

test("re-adding a module into its leftover folder keeps the permission registry and doctor current", async (t) => {
  const addIam = require("../commands/addIam");
  const doctor = require("../commands/doctor");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-refs-readd-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addIam({}));
  await inScratch(root, () => addModule("client", { fields: "name:string!" }));
  await inScratch(root, () => addModule("asset", { fields: "name:string!,client:ref(client)" }));
  fs.rmSync(path.join(root, "src/modules/asset/asset.spec.js"));
  await inScratch(root, () => addModule("asset", { fields: "name:string!,client:ref(client)" }));

  const registry = fs.readFileSync(path.join(root, "src/modules/roles/_generated/permissions.registry.js"), "utf8");
  assert.match(registry, /asset:create/);

  // `client` existed (and had its archive/delete use cases authored) before
  // `asset` declared its ref to it, giving `client` a referencedBy entry
  // (onDelete: "restrict" by default) its own authored use cases predate —
  // but add-module's own refreshCrossModuleDerived re-applies every
  // sibling's spec (commands/emitReferencedBy.js, task 7 IMPORTANT 3),
  // which re-renders client's untouched archive/delete the same way
  // README.md has always followed the spec, so client comes out of this
  // already wired.

  let failure = null;
  await inScratch(root, () => doctor({}).catch((error) => { failure = error; }));
  assert.equal(failure, null, "doctor passes");
});

test("the derived reference files are written for every module and follow other modules' specs", async (t) => {
  const doctor = require("../commands/doctor");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-refs-derived-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  const modulesDir = path.join(root, "src/modules");
  const writeSpec = (modulePath, spec) => {
    const dir = path.join(modulesDir, ...modulePath.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${spec.name}.spec.js`), `module.exports = ${JSON.stringify(spec, null, 2)};\n`);
  };
  const read = (rel) => fs.readFileSync(path.join(modulesDir, rel), "utf8");

  await inScratch(root, () => addModule("client", { fields: "name:string!", statuses: "active,inactive" }));
  // Statuses up front: the authored use-case and controller barrels are
  // written once, so a module that gains statuses later needs `--force`.
  await inScratch(root, () =>
    addModule("project", { fields: "title:string!", statuses: "draft,active,closed,archived" })
  );
  writeSpec("project", {
    name: "project",
    statuses: ["draft", "active", "closed", "archived"],
    fields: {
      title: "string!",
      client: { type: "ref", to: "client", required: true, copy: { clientName: "name" }, mode: "sync" },
    },
  });
  await inScratch(root, () => addSubModule("project", "milestone", { fields: "title:string!" }));
  await inScratch(root, () => addModule("task", { fields: "title:string!" }));
  const taskSpec = (fields) => ({ name: "task", fields: { title: "string!", ...fields } });
  writeSpec("task", taskSpec({
    project: "ref(project)!",
    milestone: { type: "ref", to: "project/milestone", within: "project" },
  }));
  // Every module here was scaffolded before the ref that now points at it
  // existed (client before project, project before milestone/task's refs,
  // task's own placeholder fields before its real ref-bearing spec was
  // written) — the same order dependency task 7's references.wired doctor
  // check exists to catch. `generateCommand(undefined, {})`'s own
  // refreshCrossModuleDerived re-applies every module's spec (commands/
  // emitReferencedBy.js, task 7 IMPORTANT 3), which re-renders each
  // module's untouched reference-related use cases the same way README.md
  // has always followed the spec — so every module below comes out of this
  // already wired, with no extra step needed here.
  await inScratch(root, () => generateCommand(undefined, {}));

  for (const module of ["client", "project", "project/milestone", "task"]) {
    for (const file of ["references.js", "referencedBy.js", "copySync.js"]) {
      const source = read(path.join(module, "_generated", file));
      assert.match(source, /kimepop:generated/);
      assert.doesNotThrow(() => new vm.Script(source), `${module}/${file} does not parse`);
    }
  }

  // The target's guard names the modules that refer to it, wherever they are.
  const projectGuard = read("project/_generated/referencedBy.js");
  assert.match(projectGuard, /module: "task", field: "project"/);
  assert.match(projectGuard, /module: "project\/milestone", field: "project"/);
  assert.match(read("client/_generated/copySync.js"), /subscriptions: Object\.freeze\(\[\]\)/);
  assert.match(read("project/_generated/copySync.js"), /field: "client"/);
  assert.match(read("task/_generated/references.js"), /get "project\/milestone"\(\)/);
  assert.match(read("project/_generated/events.js"), /COPIES_SYNCED/);

  // Editing one spec and regenerating only that module still refreshes every
  // other module's referenced-by guard.
  writeSpec("task", taskSpec({ client: "ref(client)" }));
  await inScratch(root, () => generateCommand("task", {}));
  const after = read("project/_generated/referencedBy.js");
  assert.notEqual(after, projectGuard);
  assert.doesNotMatch(after, /module: "task"/);
  assert.match(read("client/_generated/referencedBy.js"), /module: "task", field: "client"/);

  let failure = null;
  await inScratch(root, () => doctor({}).catch((error) => { failure = error; }));
  assert.equal(failure, null, "doctor passes");
});

test("the generated use cases run the reference checks, and refuse before writing", async (t) => {
  const errors = require("../templates/core/builders/errors/types");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-refs-usecases-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  const modulesDir = path.join(root, "src/modules");
  // The specs are written before anything is generated: use cases are
  // authored files, written once, so a module whose spec gains a ref after
  // the scaffold keeps the use cases it was first given.
  const writeSpec = (modulePath, spec) => {
    const dir = path.join(modulesDir, ...modulePath.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${spec.name}.spec.js`),
      `module.exports = ${JSON.stringify(spec, null, 2)};\n`
    );
  };

  await inScratch(root, () => addModule("client", { fields: "name:string!", statuses: "active,inactive,archived" }));
  writeSpec("project", {
    name: "project",
    statuses: ["draft", "active", "closed", "archived"],
    bulk: true,
    fields: {
      title: "string!",
      client: { type: "ref", to: "client", required: true, copy: { clientName: "name" }, mode: "sync" },
    },
  });
  writeSpec("task", {
    name: "task",
    fields: { title: "string!", project: { type: "ref", to: "project", onArchive: "restrict" } },
  });
  await inScratch(root, () => generateCommand(undefined, {}));

  /* ---------- project: create, bulk create and update check references ---------- */

  const buildMakeEntity = require("../templates/core/builders/buildMakeEntity");
  const { enforcePolicy } = require("../templates/core/utils/policy");
  const { makeEvent } = require("../templates/core/events/eventEnvelope");
  const clock = { now: () => new Date("2026-09-17T10:00:00Z") };
  // The module's own derived field rules, so a copy field the checks return
  // is carried by the entity exactly as it is in a real project.
  const { projectFieldRules } = withGeneratedRuntime(() =>
    require(path.join(modulesDir, "project/_generated/fieldRules"))
  );
  const makeProject = buildMakeEntity({
    ID: { createID: () => "p-new" },
    clock,
    entityName: "project",
    fieldRules: projectFieldRules,
    statuses: ["draft", "active", "closed", "archived"],
  });

  const writes = [];
  const resolveCalls = [];
  const projectRepository = {
    async create(doc) { writes.push(["create", doc]); return doc; },
    async createMany(docs) { writes.push(["createMany", docs]); return docs; },
    async findById() { return { projectId: "p1", title: "One", client: "c1", clientName: "One Ltd", status: "draft", version: 4, isArchived: false, metadata: {} }; },
    async updateById(id, doc) { writes.push(["updateById", doc]); return doc; },
    async archiveById(id, doc) { writes.push(["archiveById", doc]); return doc; },
    async deleteById() { writes.push(["deleteById"]); return { deleted: true, deletedCount: 1 }; },
  };
  // The real derived functions are exercised by the generators' own tests;
  // here they are faked so the use case's own ordering is what is measured.
  const resolveReferences = async (args) => {
    resolveCalls.push(args);
    const client = args.next && args.next.client;
    if (client === "bad") throw new errors.BusinessRuleError("client bad does not exist", ["client"]);
    return { clientName: client ? `${client} Ltd` : null };
  };
  const resolveReferencesMany = async (items) => {
    resolveCalls.push({ many: items.length });
    return items.map((item) => ({ clientName: `${item.client} Ltd` }));
  };
  const published = [];
  const projectDeps = {
    projectRepository,
    makeProject,
    eventsHandler: { publish: (name, event) => published.push([name, event]) },
    ProjectEvents: { CREATED: "PROJECT_CREATED", BULK_CREATED: "PROJECT_BULK_CREATED", UPDATED: "PROJECT_UPDATED", ARCHIVED: "PROJECT_ARCHIVED", DELETED: "PROJECT_DELETED" },
    makeEvent,
    assertCanAccessProject: () => true,
    enforcePolicy,
    handleServiceError: (error) => { throw error; },
    resolveReferences,
    resolveReferencesMany,
    assertNotReferenced: async () => {},
  };
  const load = (module, file) => require(path.join(modulesDir, module, "use-cases", file))(projectDeps);
  const actor = { userId: "u1", fullName: "U", email: "u@x" };

  const createProjectUseCase = load("project", "createProject.js");
  const created = await createProjectUseCase({ actor, data: { title: "One", client: "c1" } });
  assert.equal(created.clientName, "c1 Ltd", "the copy the checks returned is persisted");
  assert.deepEqual(resolveCalls[0], { next: { title: "One", client: "c1" } });

  // A reference that does not resolve refuses with a 422-class error, and
  // nothing is written or published.
  writes.length = 0;
  published.length = 0;
  await assert.rejects(
    () => createProjectUseCase({ actor, data: { title: "Two", client: "bad" } }),
    (error) => error instanceof errors.BusinessRuleError && /client bad does not exist/.test(error.message)
  );
  assert.deepEqual(writes, [], "no write for a reference that does not resolve");
  assert.deepEqual(published, [], "nothing published");

  const createProjects = load("project", "createProjects.js");
  const many = await createProjects({ actor, items: [{ title: "A", client: "c1" }, { title: "B", client: "c2" }] });
  assert.deepEqual(many.map((p) => p.clientName), ["c1 Ltd", "c2 Ltd"], "copies land per item");
  assert.deepEqual(resolveCalls.at(-1), { many: 2 });

  const updateProject = load("project", "updateProject.js");
  const updated = await updateProject({ projectId: "p1", actor, changes: { client: "c9" } });
  assert.equal(updated.clientName, "c9 Ltd", "the copy follows the new reference");
  // The checks read the record as it will be, with the stored one beside it.
  const updateCall = resolveCalls.at(-1);
  assert.equal(updateCall.next.client, "c9");
  assert.equal(updateCall.next.title, "One", "an untouched field is still in `next`");
  assert.equal(updateCall.previous.clientName, "One Ltd");
  assert.equal(published.at(-1)[1].changes.clientName, "c9 Ltd", "the event carries what was applied");

  /* ---------- project: archive and delete refuse a referenced record ---------- */

  const refusal = new errors.BusinessRuleError("project p1 is referenced by 3 tasks");
  const guardCalls = [];
  const guarded = (file) =>
    require(path.join(modulesDir, "project", "use-cases", file))({
      ...projectDeps,
      assertNotReferenced: async (args) => {
        guardCalls.push(args);
        throw refusal;
      },
    });

  for (const [file, operation] of [["archiveProject.js", "archive"], ["deleteProject.js", "delete"]]) {
    writes.length = 0;
    published.length = 0;
    const run = guarded(file);
    await assert.rejects(
      () => run({ projectId: "p1", actor, reason: "no longer needed" }),
      (error) => error === refusal
    );
    assert.deepEqual(guardCalls.at(-1), { id: "p1", operation });
    assert.deepEqual(writes, [], `${file}: nothing written`);
    assert.deepEqual(published, [], `${file}: nothing published`);
  }

  // The bulk variants reuse the single use case, so the guard holds there too.
  writes.length = 0;
  const deleteProjects = require(path.join(modulesDir, "project", "use-cases", "deleteProjects.js"))({
    deleteProject: guarded("deleteProject.js"),
    handleServiceError: (error) => { throw error; },
  });
  await assert.rejects(() => deleteProjects({ ids: ["p1", "p2"], actor, reason: "r" }), (e) => e === refusal);
  assert.deepEqual(writes, []);

  /* ---------- the wiring the barrels and handlers carry ---------- */

  const barrel = fs.readFileSync(path.join(modulesDir, "project/use-cases/index.js"), "utf8");
  assert.match(barrel, /require\("\.\.\/_generated\/references"\)/);
  assert.match(barrel, /require\("\.\.\/_generated\/referencedBy"\)/);
  const handlers = fs.readFileSync(path.join(modulesDir, "project/handlers/projectHandlers.js"), "utf8");
  assert.match(handlers, /sync: require\("\.\.\/_generated\/copySync"\)/);
  // client's archive/delete predate project's ref to it (client was
  // scaffolded first via addModule, before project.spec.js — written
  // directly, never through addModule — existed at all), yet they are
  // wired: generateCommand(undefined, {})'s own refreshCrossModuleDerived
  // re-applies every module's spec (commands/emitReferencedBy.js, task 7
  // IMPORTANT 3), re-rendering an untouched archive/delete through the same
  // rule README.md has always followed.
  const clientArchive = fs.readFileSync(path.join(modulesDir, "client/use-cases/archiveClient.js"), "utf8");
  assert.match(clientArchive, /assertNotReferenced/);
  assert.match(
    fs.readFileSync(path.join(modulesDir, "client/use-cases/createClient.js"), "utf8"),
    /const entity = makeClient\(\{ \.\.\.data, createdBy: actor, lastModifiedBy: actor \}\);/
  );
});

/**
 * A sibling gaining a ref rewrites more than the target's guard: its derived
 * reference test and its docs/API.md read `spec.referencedBy` too. When only
 * the guard was refreshed, the target kept a test asserting "referenced by
 * nothing" that called `assertNotReferenced` against the *real* project
 * repository — under jest that hung for 5s and then logged a mongoose
 * buffering timeout — and its API.md lost the "Referenced by" table.
 */
test("a sibling's new ref refreshes the target's reference test and API.md, not just its guard", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-refresh-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addModule("client", { fields: "name:string!" }));

  const clientDir = path.join(root, "src", "modules", "client");
  const testPath = path.join(clientDir, "tests", "_generated", "references.test.js");
  const apiPath = path.join(clientDir, "docs", "API.md");

  // Before the referrer exists, both say so.
  assert.match(fs.readFileSync(testPath, "utf8"), /is referenced by nothing/);
  assert.doesNotMatch(fs.readFileSync(apiPath, "utf8"), /## Referenced by/);

  // `onDelete: "restrict"` is the default, so a plain ref is enough.
  await inScratch(root, () =>
    addModule("project", { fields: "title:string!,client:ref(client)!" })
  );

  const refreshedTest = fs.readFileSync(testPath, "utf8");
  assert.doesNotMatch(refreshedTest, /is referenced by nothing/);
  assert.match(refreshedTest, /"module": "project"/);
  assert.match(refreshedTest, /"label": "projects"/);
  assert.match(
    refreshedTest,
    /refuses a delete while other records reference this client, naming the counts/
  );
  new vm.Script(refreshedTest);

  const refreshedApi = fs.readFileSync(apiPath, "utf8");
  assert.match(refreshedApi, /## Referenced by/);
  assert.match(refreshedApi, /\| `project` \| `client` \| restrict \| allow \|/);

  // The guard itself is refreshed as before.
  assert.match(
    fs.readFileSync(path.join(clientDir, "_generated", "referencedBy.js"), "utf8"),
    /module: "project", field: "client"/
  );

  // A module nothing refers to (project) drives its no-op assertions through
  // a repositories override whose every access throws, so a file left stale
  // by some future command fails loudly instead of querying mongoose. That
  // the proxy actually refuses is proved against a guard that *has* entries
  // in tests/generators.test.js.
  const projectTest = fs.readFileSync(
    path.join(root, "src", "modules", "project", "tests", "_generated", "references.test.js"),
    "utf8"
  );
  assert.match(projectTest, /assertNotReferenced\(\{ id: "x", operation, repositories: UNTOUCHABLE \}\)/);
  // client declares no refs of its own, so its resolve no-op is overridden
  // the same way.
  assert.match(refreshedTest, /resolveReferences\(\{ next: \{\}, repositories: UNTOUCHABLE \}\)/);
});

test("--plural rescues a name whose singular equals its plural, and the whole module follows it", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-plural-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  // Without --plural this name cannot normalise at all, so the override has
  // to survive being written to the spec file and read back.
  await inScratch(root, () =>
    addModule("news", { plural: "newsItems", fields: "title:string!" })
  );

  const moduleDir = path.join(root, "src", "modules", "news");
  const spec = fs.readFileSync(path.join(moduleDir, "news.spec.js"), "utf8");
  assert.match(spec, /"plural": "newsItems"/);
  assert.match(spec, /"basePath": "news-items"/);

  // Regenerating from the file alone must not fail, and must not rename.
  await inScratch(root, () => generateCommand("news", {}));
  assert.match(
    fs.readFileSync(path.join(moduleDir, "docs", "API.md"), "utf8"),
    /\/api\/v1\/news-items/
  );
  assert.match(
    fs.readFileSync(path.join(moduleDir, "_generated", "schema.js"), "utf8"),
    /newsId/
  );
  assert.ok(fs.existsSync(path.join(moduleDir, "use-cases", "listNewsItems.js")));
});

test("--singular and --plural rename the entity, and every generated file uses the new name", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-singular-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () =>
    addModule("vehicle", { singular: "car", plural: "cars", fields: "plate:string!" })
  );

  const moduleDir = path.join(root, "src", "modules", "vehicle");
  // The spec file is named after the overridden singular, and says so — the
  // banner printed at scaffold time would otherwise be a lie the next
  // `generate` corrected by renaming everything.
  assert.ok(fs.existsSync(path.join(moduleDir, "car.spec.js")));
  const spec = fs.readFileSync(path.join(moduleDir, "car.spec.js"), "utf8");
  assert.match(spec, /"singular": "car"/);
  assert.match(spec, /"plural": "cars"/);

  assert.ok(fs.existsSync(path.join(moduleDir, "entities", "car.js")));
  assert.ok(!fs.existsSync(path.join(moduleDir, "entities", "vehicle.js")));
  assert.match(fs.readFileSync(path.join(moduleDir, "_generated", "schema.js"), "utf8"), /carId/);
  assert.match(
    fs.readFileSync(path.join(moduleDir, "docs", "API.md"), "utf8"),
    /\/api\/v1\/cars/
  );

  // And a later generate from the file alone keeps all of it.
  await inScratch(root, () => generateCommand("vehicle", {}));
  assert.ok(fs.existsSync(path.join(moduleDir, "entities", "car.js")));
  assert.match(fs.readFileSync(path.join(moduleDir, "_generated", "schema.js"), "utf8"), /carId/);
});
