const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const createProject = require("../commands/createProject");
const addModule = require("../commands/addModule");
const addSubModule = require("../commands/addSubModule");
const addIam = require("../commands/addIam");
const generateCommand = require("../commands/generateCommand");
const doctor = require("../commands/doctor");
const { normalizeSpec } = require("../utils/spec");
const { generatedBanner } = require("../utils/fs");
const {
  generatePermissionRegistry,
  REGISTRY_SOURCE_LABEL,
} = require("../generators/permissionRegistry");

async function inDir(dir, fn) {
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(cwd);
  }
}

/** Runs doctor, capturing its report instead of printing it. */
async function runDoctor(root, options = {}) {
  const log = console.log;
  const lines = [];
  console.log = (...args) => lines.push(args.join(" "));
  try {
    let failed = false;
    await inDir(root, () => doctor(options).catch(() => (failed = true)));
    return { failed, report: lines.join("\n") };
  } finally {
    console.log = log;
  }
}

async function scaffold(t, { subModule = false } = {}) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  try {
    await inDir(scratch, () => createProject("demo"));
    const root = path.join(scratch, "demo");
    await inDir(root, () =>
      addModule("asset", {
        domain: "assetManagement",
        fields: "name:string!,category:enum(ICT,Furniture)!",
        statuses: "draft,active,archived",
      })
    );
    if (subModule) {
      // A sub-module's parent field is a checked ref with onDelete:
      // "restrict" (design §1), so "asset" gains a referencedBy entry it
      // didn't have when its own archive/delete use cases were first
      // authored. `addSubModule`'s own refreshCrossModuleDerived now
      // re-applies every sibling's spec (commands/emitReferencedBy.js,
      // task 7 IMPORTANT 3), which re-renders an untouched archive/delete
      // through the same rule README.md has always followed — so "asset"
      // comes out of this already wired, with no extra step needed here.
      await inDir(root, () =>
        addSubModule("asset", "disposal", { fields: "method:enum(auction)!" })
      );
    }
    return { root, moduleDir: path.join(root, "src", "modules", "asset") };
  } finally {
    console.log = log;
  }
}

test("a freshly generated project passes every check", async (t) => {
  const { root } = await scaffold(t);
  const { failed, report } = await runDoctor(root);

  assert.equal(failed, false, report);
  assert.match(report, /all checks passed/);
  assert.doesNotMatch(report, /FAIL/);
});

test("doctor walks sub-modules as well as modules (§4.2)", async (t) => {
  const { root } = await scaffold(t, { subModule: true });
  const { failed, report } = await runDoctor(root);

  assert.equal(failed, false, report);
  assert.match(report, /Module: asset\b/);
  assert.match(report, /Module: asset\/disposal/);
});

test("a hand-edited generated file is reported, not silently overwritten", async (t) => {
  const { root, moduleDir } = await scaffold(t);
  fs.appendFileSync(
    path.join(moduleDir, "_generated", "validators.js"),
    "\n// edited by hand\n"
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /stale or hand-edited: _generated\/validators\.js/);
});

test("a spec that drifted from its generated files is reported", async (t) => {
  const { root, moduleDir } = await scaffold(t);
  const specPath = path.join(moduleDir, "asset.spec.js");
  fs.writeFileSync(
    specPath,
    fs
      .readFileSync(specPath, "utf8")
      .replace('"fields": {', '"fields": {\n    "serial": { "type": "string" },')
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /run `kimepop generate asset`/);
});

test("removing the audit middleware fails the §16.3 check", async (t) => {
  const { root, moduleDir } = await scaffold(t);
  const handler = path.join(moduleDir, "handlers", "assetHandlers.js");

  // The import stays; only the wiring goes. A check that greps the whole
  // file would miss this.
  fs.writeFileSync(
    handler,
    fs.readFileSync(handler, "utf8").replace(/middleware: \[[^\]]*\]/s, "middleware: []")
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /makeAuditHandler is not in the handler middleware array/);
});

test("an inputOnly field added after the use case was authored is reported (§13)", async (t) => {
  // use-cases/create<S>.js is authored once and never rewritten (CLAUDE.md's
  // generated/authored split). Adding an inputOnly field to the spec after
  // that file already exists leaves it spreading `...data` straight into
  // make<S>() with nothing else to catch it — for a password specifically,
  // passwordHash is never set and the account can never authenticate, with
  // nothing in the response or logs to explain why (Important 4 of the
  // inputOnly review).
  const { root, moduleDir } = await scaffold(t);
  const specPath = path.join(moduleDir, "asset.spec.js");
  fs.writeFileSync(
    specPath,
    fs
      .readFileSync(specPath, "utf8")
      .replace(
        '"fields": {',
        '"fields": {\n    "serial": { "type": "string", "inputOnly": true, "required": true },'
      )
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(
    report,
    /use-cases\/createAsset\.js does not strip inputOnly field\(s\): serial/
  );
});

test("an unwired use case is reported rather than producing a missing route", async (t) => {
  const { root, moduleDir } = await scaffold(t);
  fs.writeFileSync(
    path.join(moduleDir, "use-cases", "submitAssetForApproval.js"),
    "module.exports = () => async () => {};\n"
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /submitAssetForApproval not referenced by index\.js/);
});

test("an unwired use case exported as a bare async function is reported", async (t) => {
  // The wiring check must not narrow to `build[A-Z]`-named factory
  // functions — a hand-written use case exported as
  // `module.exports = async function submitAsset() {}` is just as unwired,
  // and a regex keyed on the name would silently stop reporting it.
  const { root, moduleDir } = await scaffold(t);
  fs.writeFileSync(
    path.join(moduleDir, "use-cases", "submitAsset.js"),
    "module.exports = async function submitAsset() {};\n"
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /submitAsset not referenced by index\.js/);
});

test("an invalid spec is reported without crashing the run", async (t) => {
  const { root, moduleDir } = await scaffold(t);
  fs.writeFileSync(
    path.join(moduleDir, "asset.spec.js"),
    'module.exports = { name: "asset", fields: { version: "string" } };\n'
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /Spec is invalid/);
  assert.match(report, /provided by the framework/);
});

test("a module missing its README fails the §22 check", async (t) => {
  const { root, moduleDir } = await scaffold(t);
  fs.rmSync(path.join(moduleDir, "README.md"));

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /no README\.md/);
});
test("a stale generated actor snapshot is reported", async (t) => {
  const { root } = await scaffold(t);

  fs.writeFileSync(
    path.join(root, "kimepop.config.js"),
    'module.exports = { actor: { office: { type: "string" } } };\n'
  );

  // Config declares a field the generated file does not have yet.
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /actor snapshot/i);
  assert.match(report, /kimepop generate/);
});

test("a project with no kimepop.config.js still passes", async (t) => {
  const { root } = await scaffold(t);
  assert.equal(fs.existsSync(path.join(root, "kimepop.config.js")), true);

  fs.rmSync(path.join(root, "kimepop.config.js"));

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
});

test("a deleted actor OpenAPI schema fails §7.2 even though the reducer is current", async (t) => {
  const { root } = await scaffold(t);

  // Every module's createdBy still $refs ActorSnapshot, so deleting only
  // this file leaves a dangling reference in the served OpenAPI document —
  // the reducer file alone matching kimepop.config.js is not enough.
  fs.rmSync(path.join(root, "src", "docs", "_generated", "actor.swagger.js"));

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /actor OpenAPI schema/i);
  assert.match(report, /kimepop generate/);
});

test("a hand-edited actor OpenAPI schema is reported, not silently accepted", async (t) => {
  const { root } = await scaffold(t);

  fs.appendFileSync(
    path.join(root, "src", "docs", "_generated", "actor.swagger.js"),
    "\n// edited by hand\n"
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /actor OpenAPI schema is stale or hand-edited/);
});

/* ---------- Task 8: permission registry ---------- */

test("a role granting an unknown permission is reported", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  const rolesDir = path.join(root, "src", "modules", "roles");
  fs.mkdirSync(path.join(rolesDir, "seed"), { recursive: true });
  fs.writeFileSync(
    path.join(rolesDir, "seed", "roles.json"),
    JSON.stringify([{ name: "ghost", permissions: ["asset:read", "nonexistent:action"] }])
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /nonexistent:action/);
});

test("a project without IAM is not asked for a permission registry", async (t) => {
  const { root } = await scaffold(t);
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
  assert.doesNotMatch(report, /registry/i);
});

test("a role granting only real, concrete permissions passes — not just wildcards", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  // The shipped default (administrator: ["*"]) is skipped by the wildcard
  // rule and would pass trivially even with a broken check. A role file a
  // real project would plausibly ship — concrete grants, no wildcard — is
  // the one that actually exercises "does this permission exist?".
  const rolesDir = path.join(root, "src", "modules", "roles");
  fs.writeFileSync(
    path.join(rolesDir, "seed", "roles.json"),
    JSON.stringify([
      { name: "assetClerk", permissions: ["asset:read", "asset:create"], isSystem: false },
    ])
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
  assert.match(report, /permissions defined/);
});

test("add-iam ships a default administrator role file", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  const seedPath = path.join(root, "src", "modules", "roles", "seed", "roles.json");
  assert.ok(fs.existsSync(seedPath), "seed/roles.json must be shipped by add-iam");

  const roles = JSON.parse(fs.readFileSync(seedPath, "utf8"));
  assert.deepEqual(roles, [
    { name: "administrator", description: "Full access to every module.", permissions: ["*"], isSystem: true },
  ]);
});

test("a permission registry that has drifted from the specs is reported, and generate fixes it", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  // `add-module` now keeps the registry current on its own (see "add-module
  // keeps the permission registry current" below), so a hand-edit is the
  // realistic way a project's registry goes stale today — the same pattern
  // as "a hand-edited generated file is reported" above.
  const registryPath = path.join(
    root,
    "src",
    "modules",
    "roles",
    "_generated",
    "permissions.registry.js"
  );
  fs.appendFileSync(registryPath, "\n// edited by hand\n");

  const before = await runDoctor(root);
  assert.equal(before.failed, true);
  assert.match(before.report, /permission registry is stale/);

  await inDir(root, () => generateCommand(undefined, {}));

  const after = await runDoctor(root);
  assert.equal(after.failed, false, after.report);
});

test("add-module keeps the permission registry current without a separate `generate`", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  // Before this fix, add-module left the registry stale until a follow-up
  // `kimepop generate` — friction the staleness check was never meant to
  // add to the ordinary workflow of adding a module to an IAM-enabled
  // project.
  await inDir(root, () => addModule("invoice", { fields: "amount:number!" }));

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
  assert.match(report, /permissions defined/);
});

test("add-sub-module keeps the permission registry current without a separate `generate`", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));
  await inDir(root, () =>
    addSubModule("asset", "disposal", { fields: "method:enum(auction)!" })
  );
  // "asset" gains a referencedBy entry the moment "disposal" declares its
  // parent ref, and addSubModule's own refreshCrossModuleDerived already
  // wires it (see scaffold's subModule branch) — a manual regenerate here
  // would call generateCommand, which calls emitPermissionRegistry itself,
  // defeating the point of this test (that add-sub-module alone keeps the
  // registry current, with no separate generate needed).

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
});

test("add-module on a project without IAM does not create a roles module", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addModule("invoice", { fields: "amount:number!" }));

  assert.equal(fs.existsSync(path.join(root, "src", "modules", "roles")), false);
});

test("the permission registry carries the generated-file banner like every other derived file", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  const registryPath = path.join(
    root,
    "src",
    "modules",
    "roles",
    "_generated",
    "permissions.registry.js"
  );
  const body = fs.readFileSync(registryPath, "utf8");
  assert.match(body, /kimepop:generated — do not edit/);
});

test("a malformed seed/roles.json (an object, not an array) is a failed check, not a crash", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  const seedPath = path.join(root, "src", "modules", "roles", "seed", "roles.json");
  fs.writeFileSync(seedPath, JSON.stringify({ administrator: { permissions: ["*"] } }));

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /roles\.json must be a JSON array/);
  assert.doesNotMatch(report, /not iterable/);
  // The run continues past the malformed file instead of aborting — every
  // later project check and every module check still ran and is visible.
  assert.match(report, /Module: asset\b/);
});

test("a null entry in seed/roles.json is reported, not thrown", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  const seedPath = path.join(root, "src", "modules", "roles", "seed", "roles.json");
  fs.writeFileSync(seedPath, JSON.stringify([null]));

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /contains a role entry that is not an object/);
  assert.match(report, /Module: asset\b/);
});

test("a role's permissions field that is a string rather than an array is reported, not iterated character by character", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  const seedPath = path.join(root, "src", "modules", "roles", "seed", "roles.json");
  fs.writeFileSync(
    seedPath,
    JSON.stringify([{ name: "ghost", permissions: "asset:read" }])
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /non-array "permissions" field/);
  // The old bug: iterating a string permission character-by-character
  // reported single letters as unknown permissions.
  assert.doesNotMatch(report, /no module defines: [a-z], /);
});

test("a project-level check that throws does not abort the rest of the report", async (t) => {
  const { root } = await scaffold(t);

  // An unmodified, pre-existing check (project.env) throws when .gitignore
  // exists but is a directory rather than a file — a real, if unusual,
  // filesystem state, not a contrived one. Used here only to exercise the
  // project-level loop's exception safety without touching any check's own
  // code.
  fs.rmSync(path.join(root, ".gitignore"));
  fs.mkdirSync(path.join(root, ".gitignore"));

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /\.env is not committed/);
  // The run continued past the throwing check: later project checks and
  // every module check still ran.
  assert.match(report, /Module: asset\b/);
});

test("granting \"*\" is not reported as unknown when the registry has no permissions defined yet", async (t) => {
  // A project with `src/modules/roles` present but no spec anywhere that
  // defines a permission — the edge case where ALL_PERMISSIONS is empty.
  // Built from create-project alone (no add-module, no add-iam, whose own
  // users/roles/sessions specs would define real permissions) so
  // ALL_PERMISSIONS is genuinely empty and the stub registry below matches
  // what doctor's own in-memory comparison expects.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
  } finally {
    console.log = log;
  }

  const rolesDir = path.join(root, "src", "modules", "roles");
  fs.mkdirSync(path.join(rolesDir, "_generated"), { recursive: true });
  fs.writeFileSync(
    path.join(rolesDir, "_generated", "permissions.registry.js"),
    generatedBanner("js", REGISTRY_SOURCE_LABEL) + generatePermissionRegistry([])
  );
  fs.mkdirSync(path.join(rolesDir, "seed"), { recursive: true });
  fs.writeFileSync(
    path.join(rolesDir, "seed", "roles.json"),
    JSON.stringify([{ name: "administrator", permissions: ["*"] }])
  );

  const { report } = await runDoctor(root);
  assert.match(report, /no permissions defined yet/);
  assert.doesNotMatch(report, /no module defines: \*/);
});

test("PERMISSIONS_BY_MODULE merges permissions on a module-name collision instead of one overwriting the other", () => {
  const a = normalizeSpec({ name: "asset", fields: {}, actions: ["find"] });
  const b = normalizeSpec({
    name: "procurementAsset",
    singular: "asset",
    fields: {},
    actions: ["create"],
  });

  // Same fixed-input-source pattern as tests/permissionRegistry.test.js's
  // load() helper: the generator's own output, run as an ordinary CommonJS
  // module in this realm rather than a sandboxed one, so a plain array
  // literal compares equal to it.
  const source = generatePermissionRegistry([a, b]);
  const generatedModule = { exports: {} };
  new Function("module", "exports", source)(generatedModule, generatedModule.exports);

  assert.deepEqual(generatedModule.exports.PERMISSIONS_BY_MODULE.asset, [
    "asset:create",
    "asset:read",
  ]);
  assert.deepEqual(generatedModule.exports.ALL_PERMISSIONS, [
    "asset:create",
    "asset:read",
  ]);
});

test("auth routes missing authenticate on a protected route are reported", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  const routesFile = path.join(root, "src", "modules", "auth", "routes", "authRoutes.js");
  fs.writeFileSync(
    routesFile,
    fs
      .readFileSync(routesFile, "utf8")
      .replace(
        'router.post("/logout", authenticate,',
        'router.post("/logout",'
      )
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /\/logout is missing authenticate/);
});

test("an extra auth route is reported", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  const routesFile = path.join(root, "src", "modules", "auth", "routes", "authRoutes.js");
  fs.writeFileSync(
    routesFile,
    fs
      .readFileSync(routesFile, "utf8")
      .replace(
        "const router = express.Router();",
        'const router = express.Router();\n  router.get("/ping", (req, res) => res.json({ ok: true }));'
      )
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /expected exactly 5 routes, found 6/);
});

test("an anonymous auth route that also carries authenticate is reported", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  // Route count stays 5 and every protected route still carries
  // authenticate — only the "login/refresh are the only anonymous routes"
  // half of the check catches this.
  const routesFile = path.join(root, "src", "modules", "auth", "routes", "authRoutes.js");
  fs.writeFileSync(
    routesFile,
    fs
      .readFileSync(routesFile, "utf8")
      .replace(
        'router.post("/login", rateLimitLogin,',
        'router.post("/login", authenticate, rateLimitLogin,'
      )
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /\/login must be reachable without authenticate/);
});

test("a renamed auth route is reported as missing rather than silently going unchecked", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  // Route count stays 5, so only the per-route lookup by path catches this
  // — renaming /me to /profile leaves the /me lookup returning -1.
  const routesFile = path.join(root, "src", "modules", "auth", "routes", "authRoutes.js");
  fs.writeFileSync(
    routesFile,
    fs.readFileSync(routesFile, "utf8").replace('"/me"', '"/profile"')
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /missing route \/me/);
});

test("console.* in the spec-less auth module is reported as a warning, not a failure", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  const handlerFile = path.join(root, "src", "modules", "auth", "handlers", "authHandlers.js");
  fs.writeFileSync(
    handlerFile,
    `${fs.readFileSync(handlerFile, "utf8")}\nconsole.log("debugging");\n`
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
  assert.match(report, /WARN/);
  assert.match(report, /authHandlers\.js/);
});

test("regenerating a single module does not shrink the permission registry", async (t) => {
  const { root } = await scaffold(t);
  await inDir(root, () => addIam({}));

  const registryPath = path.join(
    root,
    "src",
    "modules",
    "roles",
    "_generated",
    "permissions.registry.js"
  );
  const before = fs.readFileSync(registryPath, "utf8");
  // Sanity: users' own permissions are really in there before the targeted
  // regenerate below, so the equality check after it is not vacuous.
  assert.match(before, /user:read/);

  // `kimepop generate asset` only reapplies asset's own spec — the registry
  // must still be built from every module in the project, not just the one
  // named on the command line, or a targeted regenerate would silently wipe
  // every other module's permissions out of it.
  await inDir(root, () => generateCommand("asset", {}));

  const after = fs.readFileSync(registryPath, "utf8");
  assert.equal(after, before);

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
});

test("doctor expects a sub-module's swagger at its parent-prefixed route, including /status", async (t) => {
  const { root, moduleDir } = await scaffold(t);
  const log = console.log;
  console.log = () => {};
  try {
    await inDir(root, () =>
      addSubModule("asset", "inspection", { fields: "note:string!", statuses: "planned,done" })
    );
  } finally {
    console.log = log;
  }

  const clean = await runDoctor(root);
  assert.equal(clean.failed, false, clean.report);

  const swaggerPath = path.join(moduleDir, "inspection", "_generated", "inspection.swagger.js");
  const body = fs.readFileSync(swaggerPath, "utf8");
  fs.writeFileSync(
    swaggerPath,
    body.replace("/api/v1/assets/inspections/{inspectionId}/status:", "/api/v1/inspections/{inspectionId}/status:")
  );
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /undocumented: \/api\/v1\/assets\/inspections\/\{inspectionId\}\/status:/);
});

test("doctor's swagger check expects a custom action's path and fails when its block goes missing", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-actions-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    await inDir(root, () =>
      addModule("invoice", {
        domain: "billing",
        fields: "number:string!",
        statuses: "draft,issued,archived",
      })
    );
  } finally {
    console.log = log;
  }

  const moduleDir = path.join(root, "src", "modules", "invoice");
  const specPath = path.join(moduleDir, "invoice.spec.js");
  const original = fs.readFileSync(specPath, "utf8");
  fs.writeFileSync(
    specPath,
    original.replace(
      "module.exports = {",
      `module.exports = {\n  customActions: { issue: { from: ["draft"], to: "issued", event: "ISSUED" } },`
    )
  );

  const log2 = console.log;
  console.log = () => {};
  try {
    await inDir(root, () => generateCommand("invoice", {}));
  } finally {
    console.log = log2;
  }

  const clean = await runDoctor(root);
  assert.equal(clean.failed, false, clean.report);

  const swaggerPath = path.join(moduleDir, "_generated", "invoice.swagger.js");
  const before = fs.readFileSync(swaggerPath, "utf8");
  assert.match(before, /\/api\/v1\/invoices\/\{invoiceId\}\/issue:/);

  // Simulate the action's documented block going missing (e.g. a hand edit).
  fs.writeFileSync(
    swaggerPath,
    before.replace("/api/v1/invoices/{invoiceId}/issue:", "/api/v1/invoices/{invoiceId}/issue-renamed:")
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /undocumented: \/api\/v1\/invoices\/\{invoiceId\}\/issue:/);
});

/* ---------- 3.1.0: unfinished work, sub-module mounts, operationIds ---------- */

async function freshProjectWithModule(t) {
  return (await scaffold(t)).root;
}

async function freshProjectWithSubModule(t) {
  return (await scaffold(t, { subModule: true })).root;
}

test("a fresh module reports unfinished work but still passes without --strict", async (t) => {
  const root = await freshProjectWithModule(t);
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false);
  assert.match(report, /TODO .*validate hook still the stub/);
  assert.match(report, /TODO .*policy still the stub/);
  assert.doesNotMatch(report, /tests are only it\.todo/);
  assert.match(report, /TODO .*README placeholder sections unfilled/);
  assert.match(report, /unfinished/);
});

test("--strict fails on unfinished authored work", async (t) => {
  const root = await freshProjectWithModule(t);
  const { failed } = await runDoctor(root, { strict: true });
  assert.equal(failed, true);
});

test("--strict explains why the run failed when only unfinished work caused it", async (t) => {
  // Without this, the summary line said "all checks passed, N unfinished"
  // while the process still exited 1 (the thrown error is `.silent`) — the
  // reason for a non-zero exit code has to be visible in the report itself.
  const root = await freshProjectWithModule(t);
  const { failed, report } = await runDoctor(root, { strict: true });
  assert.equal(failed, true);
  assert.match(report, /--strict: \d+ unfinished item\(s\) count as failures/);
  assert.doesNotMatch(report, /all checks passed/);
});

test("the --strict explanation line is absent without --strict", async (t) => {
  const root = await freshProjectWithModule(t);
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false);
  assert.doesNotMatch(report, /--strict: \d+ unfinished item\(s\) count as failures/);
  assert.match(report, /all checks passed/);
});

test("--no-exit-code as Commander passes it never throws", async (t) => {
  const root = await freshProjectWithModule(t);
  fs.writeFileSync(path.join(root, "src/modules/asset/README.md.bak"), "");
  fs.rmSync(path.join(root, "src/modules/asset/README.md"));
  const { failed, report } = await runDoctor(root, { exitCode: false });
  assert.equal(failed, false);
  assert.match(report, /FAIL .*no README\.md/);
});

test("the programmatic noExitCode option is still honoured", async (t) => {
  const root = await freshProjectWithModule(t);
  fs.rmSync(path.join(root, "src/modules/asset/README.md"));
  const { failed } = await runDoctor(root, { noExitCode: true });
  assert.equal(failed, false);
});

test("a helper file beside use cases is not an unwired use case", async (t) => {
  const root = await freshProjectWithModule(t);
  fs.writeFileSync(path.join(root, "src/modules/asset/use-cases/money.js"), "module.exports = { round: (n) => Math.round(n) };\n");
  const { report } = await runDoctor(root);
  assert.doesNotMatch(report, /money not referenced/);
});

test("filled-in authored work is no longer reported as unfinished", async (t) => {
  const root = await freshProjectWithModule(t);
  const moduleDir = path.join(root, "src/modules/asset");
  const entity = path.join(moduleDir, "entities/asset.js");
  fs.writeFileSync(
    entity,
    fs.readFileSync(entity, "utf8").replace(
      "// Add Asset business rules here.",
      "if (props.name === \"forbidden\") throw new Error(\"no\");"
    )
  );
  const policy = path.join(moduleDir, "policies/asset.policy.js");
  fs.writeFileSync(policy, fs.readFileSync(policy, "utf8").replace(/.*kimepop:policy-stub.*\n/, "  return actor != null;\n"));
  const readme = path.join(moduleDir, "README.md");
  fs.writeFileSync(readme, fs.readFileSync(readme, "utf8").replace(/> _Document the business problem[^\n]*/, "Tracks assets."));

  const { report, failed } = await runDoctor(root, { strict: true });
  assert.equal(failed, false, report);
  assert.doesNotMatch(report, /Module: asset[\s\S]*TODO/);

  // Existing and developer-authored TODOs must still block strict checks,
  // even though freshly scaffolded tests now run.
  const more = path.join(moduleDir, "tests/more.test.js");
  fs.writeFileSync(more, [
    '// it.todo("not executable")',
    '/* test["todo"]("not executable") */',
    'const itTodo = "it.todo(inside a string)";',
    'const testTitle = `test.todo(inside a string)`;',
    'it("test.todo(inside description)", () => expect(itTodo).toBeDefined());',
  ].join("\n"));
  assert.equal((await runDoctor(root, { strict: true })).failed, false);
  for (const call of ["it.todo", "test /* note */ .todo", "it['todo']", 'test["todo"]', "it[`todo`]"]) {
    fs.writeFileSync(more, call + '("unfinished case");\n');
    assert.equal((await runDoctor(root)).failed, false);
    const mixed = await runDoctor(root, { strict: true });
    assert.equal(mixed.failed, true, call);
    assert.match(mixed.report, /unfinished test in tests\/more\.test\.js/);
  }
  fs.rmSync(more);
  fs.writeFileSync(path.join(moduleDir, "tests/asset.test.js"), 'it.todo("review the asset");\n');
  const legacy = await runDoctor(root, { strict: true });
  assert.equal(legacy.failed, true);
  assert.match(legacy.report, /TODO .*tests are only it\.todo/);
});

test("doctor detects a stale generated entity fixture", async (t) => {
  const root = await freshProjectWithModule(t);
  fs.appendFileSync(path.join(root, "src/modules/asset/tests/_generated/entityFixture.js"), "\n// stale\n");
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /stale or hand-edited: .*tests\/_generated\/entityFixture\.js/);
});

test("sub-modules mounted after the parent's own routes are reported", async (t) => {
  const root = await freshProjectWithSubModule(t);
  const index = path.join(root, "src/modules/asset/index.js");
  const src = fs.readFileSync(index, "utf8");
  fs.writeFileSync(index, src.replace("routes.use(ownRoutes);", "").replace("const routes = express.Router();", "const routes = express.Router();\n  routes.use(ownRoutes);"));
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /sub-modules mount after this module's \/:id route/);
});

test("a sub-module spec without a parent field points at kimepop upgrade", async (t) => {
  const root = await freshProjectWithSubModule(t);
  const spec = path.join(root, "src/modules/asset/disposal/disposal.spec.js");
  fs.writeFileSync(spec, fs.readFileSync(spec, "utf8").replace('"parent": true,', ""));
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /Spec is invalid.*run `kimepop upgrade`/);
});

test("a duplicated operationId across modules is reported", async (t) => {
  const root = await freshProjectWithModule(t);
  const file = path.join(root, "src/modules/asset/_generated/asset.swagger.js");
  fs.appendFileSync(file, "\n/* operationId: listAssets */\n");
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /listAssets/);
});

/* ---------- final wave: the mount check ignores comments; hints allow manual edits ---------- */

test("a commented-out sub-module mount does not satisfy the mount-order check", async (t) => {
  const root = await freshProjectWithSubModule(t);
  const index = path.join(root, "src/modules/asset/index.js");
  const src = fs.readFileSync(index, "utf8");
  const broken = src
    .replace("routes.use(ownRoutes);", "")
    .replace("const routes = express.Router();", "const routes = express.Router();\n  routes.use(ownRoutes);")
    .replace("module.exports", "// routes.use(`/${built.basePath}`, built.routes); routes.use(ownRoutes)\n/* routes.use(ownRoutes) */\nmodule.exports");
  assert.notEqual(broken, src);
  fs.writeFileSync(index, broken);
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /sub-modules mount after this module's \/:id route — run `kimepop upgrade` \(or mount them by hand if upgrade listed it as a manual edit\)/);
});

test("the missing-parent hint allows for a manual edit upgrade listed", async (t) => {
  const root = await freshProjectWithSubModule(t);
  const spec = path.join(root, "src/modules/asset/disposal/disposal.spec.js");
  fs.writeFileSync(spec, fs.readFileSync(spec, "utf8").replace('"parent": true,', ""));
  const { report } = await runDoctor(root);
  assert.match(report, /run `kimepop upgrade` \(or add the parent field by hand if upgrade listed it as a manual edit\)/);
});

/* ---------- 3.2.0: custom actions ---------- */

async function projectWithActions(t, customActions) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-custom-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  try {
    await inDir(scratch, () => createProject("demo"));
    const root = path.join(scratch, "demo");
    await inDir(root, () =>
      addModule("invoice", {
        domain: "billing",
        fields: "number:string!,issuedOn:date",
        statuses: "draft,issued,archived",
      })
    );
    const moduleDir = path.join(root, "src", "modules", "invoice");
    const specPath = path.join(moduleDir, "invoice.spec.js");
    fs.writeFileSync(
      specPath,
      fs
        .readFileSync(specPath, "utf8")
        .replace("module.exports = {", `module.exports = {\n  customActions: ${customActions},`)
    );
    await inDir(root, () => generateCommand("invoice", {}));
    return { root, moduleDir };
  } finally {
    console.log = log;
  }
}

const ISSUE = `{ issue: { from: ["draft"], to: "issued", set: { issuedOn: "now" }, event: "ISSUED" } }`;

test("a custom action missing an authored file fails actions.files", async (t) => {
  const { root, moduleDir } = await projectWithActions(t, ISSUE);
  const clean = await runDoctor(root);
  assert.equal(clean.failed, false, clean.report);

  fs.rmSync(path.join(moduleDir, "actions", "issue", "issueInvoice.js"));
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /FAIL .*actions\/issue\/issueInvoice\.js.*run `kimepop generate`/);
});

test("a routes file that does not pass custom actions fails actions.routes", async (t) => {
  const { root, moduleDir } = await projectWithActions(t, ISSUE);
  const routes = path.join(moduleDir, "routes", "invoiceRoutes.js");
  fs.writeFileSync(
    routes,
    fs
      .readFileSync(routes, "utf8")
      .replace("actions: actionRoutes,", "// actions: actionRoutes,")
      .replace("const { actionControllers, actionRoutes } = require(\"../_generated/actions\");", "")
  );
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /FAIL .*routes file does not pass custom actions — run `kimepop upgrade`/);
});

test("an untouched query hook is TODO, and fails only under --strict", async (t) => {
  const { root } = await projectWithActions(t, `{ eligible: { target: "query" } }`);
  const plain = await runDoctor(root);
  assert.equal(plain.failed, false, plain.report);
  assert.match(plain.report, /TODO .*actions\/eligible\/eligible\.hook\.js/);

  const strict = await runDoctor(root, { strict: true });
  assert.equal(strict.failed, true);
});

test("a record action with set and a single to is not reported as unfinished", async (t) => {
  const { root } = await projectWithActions(t, ISSUE);
  const { report } = await runDoctor(root);
  assert.doesNotMatch(report, /issue\.hook\.js/);
});

test("a hand-routed controller key is reported as INFO without failing", async (t) => {
  const { root, moduleDir } = await projectWithActions(t, ISSUE);
  const index = path.join(moduleDir, "controllers", "index.js");
  fs.writeFileSync(
    index,
    fs
      .readFileSync(index, "utf8")
      .replace("const invoiceControllers = Object.freeze({", "const invoiceControllers = Object.freeze({\n  approveInvoice: () => ({ statusCode: 200, body: {} }),")
  );
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
  assert.match(report, /INFO .*hand-routed: approveInvoice — see docs\/UPGRADING\.md \(3\.2\.0\)/);
  assert.doesNotMatch(report, /hand-routed:.*(listInvoices|issueInvoice|validate)/);
});

/* ---------- 3.3.0: the built-in lookup is a documented route like any other ---------- */

test("doctor's swagger check requires the lookup path and fails when its block goes missing", async (t) => {
  const { root, moduleDir } = await scaffold(t);

  const clean = await runDoctor(root);
  assert.equal(clean.failed, false, clean.report);

  const swaggerPath = path.join(moduleDir, "_generated", "asset.swagger.js");
  const before = fs.readFileSync(swaggerPath, "utf8");
  assert.match(before, /\/api\/v1\/assets\/lookup:/);

  // Delete the lookup block by hand: the generated-files check would also
  // notice, so only the swagger check's own detail is asserted here.
  const withoutLookup = before.replace("/api/v1/assets/lookup:", "/api/v1/assets/look-up:");
  fs.writeFileSync(swaggerPath, withoutLookup);

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /undocumented: \/api\/v1\/assets\/lookup:/);
});

test("doctor reports a stale or deleted references test and API.md, including a sibling's refresh", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-crossmodule-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    await inDir(root, () => addModule("client", { fields: "name:string!" }));
    // `client` existed (and had its archive/delete use cases authored)
    // before this declares a ref that now restricts deleting/archiving a
    // referenced client — but add-module's own refreshCrossModuleDerived
    // re-applies every sibling's spec (commands/emitReferencedBy.js, task 7
    // IMPORTANT 3), which re-renders client's untouched archive/delete
    // through the same rule README.md has always followed, so client comes
    // out of this already wired.
    await inDir(root, () => addModule("project", { fields: "title:string!,client:ref(client)!" }));
  } finally {
    console.log = log;
  }

  const clean = await runDoctor(root);
  assert.equal(clean.failed, false, clean.report);

  const clientDir = path.join(root, "src", "modules", "client");
  const testPath = path.join(clientDir, "tests", "_generated", "references.test.js");
  const apiPath = path.join(clientDir, "docs", "API.md");

  // A hand-edited derived test is reported, not silently overwritten.
  fs.appendFileSync(testPath, "\n// hand edit\n");
  const edited = await runDoctor(root);
  assert.equal(edited.failed, true);
  assert.match(edited.report, /stale or hand-edited: tests\/_generated\/references\.test\.js/);

  // So is a deleted one, and a stale API.md — the two files a sibling's new
  // ref changes, and the ones nothing checked before 3.3.0.
  fs.rmSync(testPath);
  fs.writeFileSync(apiPath, "# stale\n");
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /tests\/_generated\/references\.test\.js \(missing\)/);
  assert.match(report, /docs\/API\.md/);
});

/* ---------- 3.3.0 task 7: reference wiring (§9, §12) and ref candidates (§1) ---------- */

/**
 * `client` and `project` (client:ref(client)!, checked, copy + mode: "sync"),
 * each scaffolded straight from its spec.js — never through `addModule` with
 * placeholder fields first — so every authored use-case and handler file is
 * written fresh against the final, ref-bearing spec rather than against
 * whatever placeholder fields an earlier `addModule` call happened to use.
 *
 * `client` necessarily exists (and is generated) before `project` can
 * declare a ref to it — the same order dependency a real project hits when
 * a module gains a referrer after the fact. But `generateCommand("project",
 * {})`'s own refreshCrossModuleDerived re-applies every sibling's spec too
 * (commands/emitReferencedBy.js, task 7 IMPORTANT 3), which re-renders an
 * untouched authored file — client's archive/delete included — the same
 * way README.md has always followed the spec. So `client` comes out of this
 * already wired, giving each wiring test below a clean baseline to break
 * one call at a time from.
 */
async function scaffoldRefs(t) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-refs-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    const modulesDir = path.join(root, "src", "modules");

    const writeSpec = (modulePath, spec) => {
      const dir = path.join(modulesDir, ...modulePath.split("/"));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `${spec.name}.spec.js`),
        `module.exports = ${JSON.stringify(spec, null, 2)};\n`
      );
    };

    writeSpec("client", { name: "client", fields: { name: "string!" } });
    await inDir(root, () => generateCommand("client", {}));

    writeSpec("project", {
      name: "project",
      fields: {
        title: "string!",
        client: {
          type: "ref",
          to: "client",
          required: true,
          copy: { clientName: "name" },
          mode: "sync",
        },
      },
    });
    // "client" gains its referencedBy entry only once this spec, with its
    // ref, is on disk — but generateCommand("project", {})'s own
    // refreshCrossModuleDerived re-applies every sibling's spec too
    // (commands/emitReferencedBy.js, task 7 IMPORTANT 3), which re-renders
    // client's untouched archive/delete through the same rule README.md has
    // always followed. So client comes out of this already wired, with no
    // extra step needed here.
    await inDir(root, () => generateCommand("project", {}));
  } finally {
    console.log = log;
  }

  return {
    root,
    clientDir: path.join(root, "src", "modules", "client"),
    projectDir: path.join(root, "src", "modules", "project"),
  };
}

test("references.sync warns when a mode: sync ref's target publishes nothing it can follow", async (t) => {
  const { root } = await scaffoldRefs(t);

  // As scaffolded, client has every standard action, so its UPDATED is there
  // to follow and the check passes.
  const before = await runDoctor(root, { exitCode: false });
  assert.match(before.report, /PASS.*Every mode: sync ref has a target that can notify it/);

  // Take the target's update (and status change) away: copySync.js now
  // subscribes to nothing, and the copy silently behaves as a snapshot.
  const log = console.log;
  console.log = () => {};
  try {
    fs.writeFileSync(
      path.join(root, "src", "modules", "client", "client.spec.js"),
      `module.exports = ${JSON.stringify(
        { name: "client", actions: ["create", "find", "list"], fields: { name: "string!" } },
        null,
        2
      )};\n`
    );
    await inDir(root, () => generateCommand(undefined, {}));
  } finally {
    console.log = log;
  }

  const after = await runDoctor(root, { exitCode: false });
  assert.match(after.report, /WARN.*Every mode: sync ref has a target that can notify it/);
  assert.match(after.report, /client → client/);
  assert.match(after.report, /behave as mode: "snapshot"/);
  // A warning, never a failure: the project still generates and still works.
  assert.equal(after.failed, false);
});

test("doctor compiles each spec once, however many modules the project has", async (t) => {
  // `references.candidates` asks about the project's other modules. It used
  // to do that through `resolveProject(m.dir)` — a fresh object each time, so
  // the spec cache (a WeakMap keyed on the project) missed on every module
  // and the whole project was re-compiled once per module: N + N² compiles,
  // which is why doctor's runtime grew with the square of the module count.
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-scale-")));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const names = ["client", "project", "task", "invoice", "vendor"];
  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    for (const [index, name] of names.entries()) {
      // Every module but the first carries a ref, so resolving a spec is as
      // expensive as it is in a real project.
      const fields = index === 0 ? "title:string!" : "title:string!,owner:ref(client)";
      await inDir(root, () => addModule(name, { fields }));
    }
  } finally {
    console.log = log;
  }

  // `utils/project.js` re-requires utils/spec on each use, so counting here
  // counts every compile the run actually makes.
  const specModule = require.cache[require.resolve("../utils/spec")].exports;
  const real = specModule.normalizeSpec;
  let compiles = 0;
  specModule.normalizeSpec = (...args) => {
    compiles += 1;
    return real(...args);
  };
  try {
    await runDoctor(root, { exitCode: false });
  } finally {
    specModule.normalizeSpec = real;
  }

  assert.ok(
    compiles <= names.length + 1,
    `expected about one compile per module, got ${compiles} for ${names.length} modules`
  );
});

/** Renames a call site (not its destructured dependency name) so the check has nothing to find. */
function breakCall(file, name) {
  const body = fs.readFileSync(file, "utf8");
  const patched = body.replace(new RegExp(`\\b${name}\\(`), `${name}XXX(`);
  assert.notEqual(patched, body, `${name}( not found in ${file}`);
  fs.writeFileSync(file, patched);
}

test("the fresh-project quickstart (add-module client, then add-module project --fields client:ref(client)!) leaves client wired and doctor at exit 0", async (t) => {
  // Task 7 IMPORTANT 3: client is scaffolded (and its archive/delete use
  // cases authored) before project — and the ref that restricts deleting or
  // archiving a referenced client — exist at all. Nothing but the ordinary
  // CLI quickstart should be needed for client to come out correctly wired;
  // no upgrade, no hand-regeneration.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-fresh-quickstart-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    await inDir(root, () => addModule("client", { fields: "name:string!" }));
    await inDir(root, () => addModule("project", { fields: "client:ref(client)!" }));
  } finally {
    console.log = log;
  }

  const clientDir = path.join(root, "src", "modules", "client", "use-cases");
  assert.match(fs.readFileSync(path.join(clientDir, "archiveClient.js"), "utf8"), /assertNotReferenced\(/);
  assert.match(fs.readFileSync(path.join(clientDir, "deleteClient.js"), "utf8"), /assertNotReferenced\(/);

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
  assert.doesNotMatch(report, /FAIL/);
});

test("a project with reference checks and referenced-by guards passes cleanly", async (t) => {
  const { root } = await scaffoldRefs(t);
  const { failed, report } = await runDoctor(root);

  assert.equal(failed, false, report);
  assert.doesNotMatch(report, /FAIL/);
  assert.match(report, /PASS\s+§9\s+Reference checks and referenced-by guards are wired/);
  assert.match(report, /PASS\s+§12\s+Handlers pass sync for copy-sync refs/);
  // project's own "client" field is a ref, not a plain string — never a candidate.
  assert.doesNotMatch(report, /could be ref/);
});

test("doctor reports a missing resolveReferences call in create<S>", async (t) => {
  const { root, projectDir } = await scaffoldRefs(t);
  breakCall(path.join(projectDir, "use-cases", "createProject.js"), "resolveReferences");

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(
    report,
    /not wired: use-cases\/createProject\.js — run `kimepop upgrade`/
  );
});

test("doctor reports a missing resolveReferences call in update<S>", async (t) => {
  const { root, projectDir } = await scaffoldRefs(t);
  breakCall(path.join(projectDir, "use-cases", "updateProject.js"), "resolveReferences");

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(
    report,
    /not wired: use-cases\/updateProject\.js — run `kimepop upgrade`/
  );
});

test("doctor reports a missing resolveReferencesMany call in bulk create<P>", async (t) => {
  const { root, projectDir } = await scaffoldRefs(t);
  breakCall(path.join(projectDir, "use-cases", "createProjects.js"), "resolveReferencesMany");

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(
    report,
    /not wired: use-cases\/createProjects\.js — run `kimepop upgrade`/
  );
});

test("doctor reports a missing reference-checking use-case file", async (t) => {
  const { root, projectDir } = await scaffoldRefs(t);
  fs.rmSync(path.join(projectDir, "use-cases", "updateProject.js"));

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /not wired: use-cases\/updateProject\.js \(missing\)/);
});

test("doctor reports a missing assertNotReferenced call in a referenced-by target's archive/delete", async (t) => {
  const { root, clientDir } = await scaffoldRefs(t);
  breakCall(path.join(clientDir, "use-cases", "archiveClient.js"), "assertNotReferenced");
  breakCall(path.join(clientDir, "use-cases", "deleteClient.js"), "assertNotReferenced");

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(
    report,
    /not wired: use-cases\/archiveClient\.js, use-cases\/deleteClient\.js — run `kimepop upgrade`/
  );
});

/* ---------- fix round: the wiring group re-renders atomically ---------- */

test("editing the use-cases barrel before a sibling declares a ref leaves the whole group untouched", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-atomic-barrel-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    await inDir(root, () => addModule("client", { fields: "name:string!" }));
    fs.appendFileSync(
      path.join(root, "src", "modules", "client", "use-cases", "index.js"),
      "\n// hand edit\n"
    );
    await inDir(root, () => addModule("project", { fields: "client:ref(client)!" }));
  } finally {
    console.log = log;
  }

  const clientUseCases = path.join(root, "src", "modules", "client", "use-cases");
  // Neither half of the pair re-rendered: the barrel is exactly the hand
  // edit, and the use case it calls was left alone rather than made to
  // destructure a dependency the (frozen) barrel never supplies.
  assert.match(fs.readFileSync(path.join(clientUseCases, "index.js"), "utf8"), /\/\/ hand edit/);
  assert.doesNotMatch(
    fs.readFileSync(path.join(clientUseCases, "archiveClient.js"), "utf8"),
    /assertNotReferenced/
  );
  assert.doesNotMatch(
    fs.readFileSync(path.join(clientUseCases, "deleteClient.js"), "utf8"),
    /assertNotReferenced/
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(
    report,
    /not wired: use-cases\/archiveClient\.js, use-cases\/deleteClient\.js — run `kimepop upgrade`/
  );
});

test("editing one use case in the wiring group leaves the barrel and its siblings untouched too", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-atomic-usecase-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    await inDir(root, () => addModule("client", { fields: "name:string!" }));
    fs.appendFileSync(
      path.join(root, "src", "modules", "client", "use-cases", "archiveClient.js"),
      "\n// hand edit\n"
    );
    await inDir(root, () => addModule("project", { fields: "client:ref(client)!" }));
  } finally {
    console.log = log;
  }

  const useCases = path.join(root, "src", "modules", "client", "use-cases");
  assert.match(fs.readFileSync(path.join(useCases, "archiveClient.js"), "utf8"), /\/\/ hand edit/);
  // The sibling that was NOT hand-edited stays exactly as it was too — the
  // group moves together or not at all.
  assert.doesNotMatch(fs.readFileSync(path.join(useCases, "deleteClient.js"), "utf8"), /assertNotReferenced/);
  assert.doesNotMatch(fs.readFileSync(path.join(useCases, "index.js"), "utf8"), /assertNotReferenced/);

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(
    report,
    /not wired: use-cases\/archiveClient\.js, use-cases\/deleteClient\.js — run `kimepop upgrade`/
  );
});

test("when the whole wiring group is untouched, the barrel and every use case re-render together", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-atomic-clean-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    await inDir(root, () => addModule("client", { fields: "name:string!" }));
    await inDir(root, () => addModule("project", { fields: "client:ref(client)!" }));
  } finally {
    console.log = log;
  }

  const useCases = path.join(root, "src", "modules", "client", "use-cases");
  assert.match(fs.readFileSync(path.join(useCases, "archiveClient.js"), "utf8"), /assertNotReferenced\(/);
  assert.match(fs.readFileSync(path.join(useCases, "deleteClient.js"), "utf8"), /assertNotReferenced\(/);
  // The barrel itself re-rendered too — it is what supplies the dependency.
  assert.match(fs.readFileSync(path.join(useCases, "index.js"), "utf8"), /assertNotReferenced/);

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
  assert.doesNotMatch(report, /FAIL/);
});

test("refreshing a sibling's reference wiring never resurrects one of its deleted authored scaffold files", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-no-resurrect-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    await inDir(root, () => addModule("client", { fields: "name:string!" }));
    fs.rmSync(path.join(root, "src", "modules", "client", "policies", "client.policy.js"));
    // Unrelated to client: this only refreshes client because client now has
    // a referencedBy entry (task 7 IMPORTANT 3), not because anyone asked
    // for client to be touched.
    await inDir(root, () => addModule("project", { fields: "client:ref(client)!" }));
  } finally {
    console.log = log;
  }

  assert.equal(
    fs.existsSync(path.join(root, "src", "modules", "client", "policies", "client.policy.js")),
    false,
    "a file deleted from a module nobody asked to regenerate must stay deleted"
  );
  // The reference wiring itself is unaffected by skipping the scaffold step.
  assert.match(
    fs.readFileSync(path.join(root, "src", "modules", "client", "use-cases", "archiveClient.js"), "utf8"),
    /assertNotReferenced\(/
  );
});

/* ---------- fix round IMPORTANT 1: custom action use cases ---------- */

test("references.wired covers a record action's own use case", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-action-refs-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    const modulesDir = path.join(root, "src", "modules");
    const writeSpec = (modulePath, spec) => {
      const dir = path.join(modulesDir, ...modulePath.split("/"));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `${spec.name}.spec.js`),
        `module.exports = ${JSON.stringify(spec, null, 2)};\n`
      );
    };

    writeSpec("client", { name: "client", fields: { name: "string!" } });
    await inDir(root, () => generateCommand("client", {}));

    writeSpec("invoice", {
      name: "invoice",
      statuses: ["draft", "issued"],
      fields: { client: { type: "ref", to: "client", required: true } },
      customActions: { issue: { from: ["draft"], to: "issued", event: "ISSUED" } },
    });
    await inDir(root, () => generateCommand("invoice", {}));
  } finally {
    console.log = log;
  }

  const actionFile = path.join(root, "src", "modules", "invoice", "actions", "issue", "issueInvoice.js");
  assert.match(fs.readFileSync(actionFile, "utf8"), /resolveReferences\(/);

  const clean = await runDoctor(root);
  assert.equal(clean.failed, false, clean.report);

  // An edited action use case is the one reference-wiring gap no command can
  // close for you — `generate` only re-renders it while untouched and no
  // upgrade codemod rewrites one — so doctor prints the edit to make rather
  // than advice that cannot work.
  breakCall(actionFile, "resolveReferences");
  const broken = await runDoctor(root);
  assert.equal(broken.failed, true);
  assert.match(broken.report, /not wired: actions\/issue\/issueInvoice\.js — this file was edited/);
  assert.doesNotMatch(
    broken.report.split("\n").find((line) => line.includes("issueInvoice.js")),
    /run `kimepop upgrade`/
  );
  assert.match(broken.report, /const REF_FIELDS = \["client"\];/);
  assert.match(broken.report, /REF_FIELDS\.includes\(key\)/);
  assert.match(broken.report, /await resolveReferences\(\{ next: \{ \.\.\.previous, \.\.\.changes \}, previous, session \}\)/);
  assert.match(broken.report, /delete the file and run `kimepop generate`/);

  // And the way out it names actually works.
  fs.rmSync(actionFile);
  const printed = console.log;
  console.log = () => {};
  try {
    await inDir(root, () => generateCommand("invoice", {}));
  } finally {
    console.log = printed;
  }
  assert.match(fs.readFileSync(actionFile, "utf8"), /resolveReferences\(/);
  const fixed = await runDoctor(root);
  assert.equal(fixed.failed, false, fixed.report);
});

/* ---------- fix round: the wiring.dependencies safety net ---------- */

test("wiring.dependencies reports a use case that destructures a name its barrel never supplies", async (t) => {
  const { root, clientDir } = await scaffoldRefs(t);
  const archiveFile = path.join(clientDir, "use-cases", "archiveClient.js");
  fs.writeFileSync(
    archiveFile,
    fs.readFileSync(archiveFile, "utf8").replace("assertNotReferenced,", "assertNotReferenced,\n  fakeExtraDependency,")
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(
    report,
    /use-cases\/archiveClient\.js destructures fakeExtraDependency, which index\.js never supplies/
  );
});

test("wiring.dependencies is clean on an untouched, unedited project", async (t) => {
  const { root } = await scaffoldRefs(t);
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
  assert.match(report, /PASS\s+§9\s+Every use case's destructured dependency is supplied by its barrel/);
});

test("a module with no refs and no referencedBy entries needs no wiring", async (t) => {
  const { root } = await scaffold(t); // the plain `asset` module — no refs anywhere
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
  assert.match(report, /PASS\s+§9\s+Reference checks and referenced-by guards are wired/);
});

test("references.wired only demands the create/update files the spec's own actions generate", async (t) => {
  // A spec with actions: ["find", "list", "create"] plus a checked ref never
  // gets an update<S>.js at all (generators/useCases.js only emits it for an
  // "update" action) — demanding it unconditionally would fail forever on a
  // file the generator must not write.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-doctor-gated-actions-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const log = console.log;
  console.log = () => {};
  let root;
  try {
    await inDir(scratch, () => createProject("demo"));
    root = path.join(scratch, "demo");
    const modulesDir = path.join(root, "src", "modules");
    const writeSpec = (modulePath, spec) => {
      const dir = path.join(modulesDir, ...modulePath.split("/"));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `${spec.name}.spec.js`),
        `module.exports = ${JSON.stringify(spec, null, 2)};\n`
      );
    };

    writeSpec("client", { name: "client", fields: { name: "string!" } });
    await inDir(root, () => generateCommand("client", {}));

    writeSpec("widget", {
      name: "widget",
      // onDelete: "allow" so client never gains a referencedBy guard
      // requirement — this test is only about the create/update half of
      // references.wired, not the archive/delete half.
      fields: { client: { type: "ref", to: "client", required: true, onDelete: "allow" } },
      actions: ["find", "list", "create"],
      bulk: false,
    });
    await inDir(root, () => generateCommand("widget", {}));
  } finally {
    console.log = log;
  }

  const widgetDir = path.join(root, "src", "modules", "widget");
  assert.equal(fs.existsSync(path.join(widgetDir, "use-cases", "updateWidget.js")), false);

  const clean = await runDoctor(root);
  assert.equal(clean.failed, false, clean.report);
  assert.doesNotMatch(clean.report, /updateWidget/);

  // create<S>.js is still checked: breaking its call still fails the run.
  breakCall(path.join(widgetDir, "use-cases", "createWidget.js"), "resolveReferences");
  const broken = await runDoctor(root);
  assert.equal(broken.failed, true);
  assert.match(broken.report, /not wired: use-cases\/createWidget\.js — run `kimepop upgrade`/);
});

test("doctor reports handlers that no longer pass sync for a copy-sync ref", async (t) => {
  const { root, projectDir } = await scaffoldRefs(t);
  const handlersFile = path.join(projectDir, "handlers", "projectHandlers.js");
  fs.writeFileSync(
    handlersFile,
    fs.readFileSync(handlersFile, "utf8").replace("sync: require", "syncCopies: require")
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(
    report,
    /handlers do not pass sync to buildMakeHandlers — run `kimepop upgrade`/
  );
});

test("handlers.sync is a no-op for a module with no mode: sync ref", async (t) => {
  const { root, clientDir } = await scaffoldRefs(t);
  // client holds no ref at all, so nothing about its handlers file — however
  // it's written — can fail this check.
  const handlersFile = path.join(clientDir, "handlers", "clientHandlers.js");
  fs.writeFileSync(
    handlersFile,
    fs.readFileSync(handlersFile, "utf8").replace("sync: require", "syncCopies: require")
  );

  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
});

test("doctor suggests a ref for a plain string field named after another module", async (t) => {
  const { root } = await scaffoldRefs(t);
  const log = console.log;
  console.log = () => {};
  try {
    await inDir(root, () =>
      addModule("invoice", { fields: "client:string!,clientId:string!,note:string!" })
    );
  } finally {
    console.log = log;
  }

  const { failed, report } = await runDoctor(root);
  // Informational only — never part of the exit code.
  assert.equal(failed, false, report);
  assert.match(report, /INFO\s+§1\s+.*could be ref\(client\): client, clientId/);
  assert.doesNotMatch(report, /could be ref\(client\): [^\n]*\bnote\b/);
});

test("doctor reports snapshot writes that can overwrite concurrent copy sync", async (t) => {
  const { root } = await scaffoldRefs(t);
  const file = path.join(root, "src/modules/project/use-cases/updateProject.js");
  const source = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, source.replace("        previous,\n        changedFields: Object.keys(applied),\n", ""));
  const { report, failed } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(report, /FAIL .*Entity writes preserve concurrent copy sync/);
  assert.match(report, /updateProject\.js.*kimepop upgrade/);
});

/* ---------- index names: two indexes MongoDB would call the same thing ---------- */

test("doctor fails a spec whose declared index takes the name of a field's own index", async (t) => {
  const { root, moduleDir } = await scaffold(t);

  const withIndexes = async (indexes) => {
    const specPath = path.join(moduleDir, "asset.spec.js");
    fs.writeFileSync(
      specPath,
      fs
        .readFileSync(specPath, "utf8")
        .replace(/\n  indexes: .*,(?=\n)/, "")
        .replace("module.exports = {", `module.exports = {\n  indexes: ${JSON.stringify(indexes)},`)
    );
    const log = console.log;
    console.log = () => {};
    try {
      await inDir(root, () => generateCommand("asset", {}));
    } finally {
      console.log = log;
    }
    return runDoctor(root);
  };

  // `category` carries no index of its own, so a declared one stands alone.
  const single = await withIndexes([{ fields: { category: 1 }, options: { sparse: true } }]);
  assert.equal(single.failed, false, single.report);
  assert.match(single.report, /PASS\s+§7\.6\s+No two indexes claim the same name/);

  // `status` is indexed by the base fields as status_1; a second, partial
  // index on the same key would be created under the same name.
  const clash = await withIndexes([
    { fields: { status: 1 }, options: { partialFilterExpression: { status: "active" } } },
  ]);
  assert.equal(clash.failed, true);
  assert.match(
    clash.report,
    /FAIL\s+§7\.6\s+No two indexes claim the same name — "status_1" is claimed by the base field status and indexes\[0\]/
  );

  const named = await withIndexes([
    {
      fields: { status: 1 },
      options: { name: "status_active", partialFilterExpression: { status: "active" } },
    },
  ]);
  assert.equal(named.failed, false, named.report);
});

/* ---------- narrowing `actions` after the module was scaffolded ---------- */

async function quietly(fn) {
  const log = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
  }
}

test("doctor names the files left over when a spec stops declaring actions, and passes once they are gone", async (t) => {
  const { root, moduleDir } = await scaffold(t);

  // add-module scaffolded every standard action; the spec now keeps three.
  const barrel = path.join(moduleDir,"controllers","index.js");
  const previous = fs.readFileSync(barrel,"utf8");
  const specPath = path.join(moduleDir, "asset.spec.js");
  fs.writeFileSync(
    specPath,
    fs
      .readFileSync(specPath, "utf8")
      .replace(/"actions": \[[^\]]*\]/, '"actions": ["find", "list", "create"], "bulk": false')
  );
  await quietly(() => inDir(root, () => generateCommand("asset", {})));

  // Untouched wiring now follows the generated action set. Also exercise
  // doctor on the authored barrel left by an earlier version.
  assert.doesNotMatch(fs.readFileSync(barrel,"utf8"), /changeAssetStatus/);
  fs.writeFileSync(barrel,previous+"\n// custom wiring\n");
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, true);
  assert.match(
    report,
    /use-cases\/: archiveAsset, archiveAssets, changeAssetStatus, createAssets, deleteAsset, deleteAssets, restoreAsset, restoreAssets, updateAsset, updateAssets are left over from actions the spec no longer declares — delete them/
  );
  // The controllers barrel is authored, so it still composes what was removed.
  assert.match(
    report,
    /controllers\/index\.js still composes createAssets, updateAsset, .*changeAssetStatus for actions the spec no longer declares — remove those entries and delete their files/
  );
  // Nothing about a file that is only waiting to be deleted is `upgrade`'s to fix.
  assert.doesNotMatch(report, /which index\.js never supplies/);

  const kept = new Set(["index.js", "findAsset.js", "listAssets.js", "createAsset.js"]);
  for (const folder of ["use-cases", "controllers"]) {
    for (const file of fs.readdirSync(path.join(moduleDir, folder))) {
      if (!kept.has(file)) fs.rmSync(path.join(moduleDir, folder, file));
    }
  }
  // An authored file that is missing is written afresh, from the spec as it is now.
  fs.rmSync(path.join(moduleDir, "controllers", "index.js"));
  await quietly(() => inDir(root, () => generateCommand("asset", {})));

  const after = await runDoctor(root);
  assert.equal(after.failed, false, after.report);
});

test("a spec written into an empty module folder scaffolds only the actions it declares", async (t) => {
  const { root } = await scaffold(t);

  const moduleDir = path.join(root, "src", "modules", "lineItem");
  fs.mkdirSync(moduleDir);
  fs.writeFileSync(
    path.join(moduleDir, "lineItem.spec.js"),
    `module.exports = ${JSON.stringify({
      name: "lineItem",
      fields: { label: { type: "string", required: true } },
      actions: ["find", "list", "create"],
      bulk: false,
    })};\n`
  );
  await quietly(() => inDir(root, () => generateCommand("lineItem", {})));

  for (const folder of ["use-cases", "controllers"]) {
    assert.deepEqual(fs.readdirSync(path.join(moduleDir, folder)).sort(), [
      "createLineItem.js",
      "findLineItem.js",
      "index.js",
      "listLineItems.js",
    ]);
  }
  const { failed, report } = await runDoctor(root);
  assert.equal(failed, false, report);
});
