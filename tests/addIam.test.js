const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const createProject = require("../commands/createProject");
const addIam = require("../commands/addIam");
const doctor = require("../commands/doctor");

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

/**
 * Runs `doctor` against `root` for real, capturing its report instead of
 * printing it, without going through `inScratch` — `inScratch` replaces
 * `console.log` with a no-op for the duration of `fn`, which would swallow
 * the very output this needs to inspect.
 */
async function runDoctor(root) {
  const cwd = process.cwd();
  const log = console.log;
  const lines = [];
  console.log = (...args) => lines.push(args.join(" "));
  process.chdir(root);
  try {
    let failed = false;
    await doctor({}).catch(() => {
      failed = true;
    });
    return { failed, report: lines.join("\n") };
  } finally {
    console.log = log;
    process.chdir(cwd);
  }
}

async function projectWithIam(t) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-iam-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  await inScratch(root, () => addIam({}));
  return root;
}

test("add-iam creates the three modules", async (t) => {
  const root = await projectWithIam(t);
  for (const name of ["users", "roles", "sessions"]) {
    assert.ok(
      fs.existsSync(path.join(root, "src", "modules", name, "index.js")),
      `${name} module missing`
    );
  }
});

test("create-project alone installs no IAM", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-noiam-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  await inScratch(scratch, () => createProject("demo"));

  assert.equal(
    fs.existsSync(path.join(scratch, "demo", "src", "modules", "users")),
    false,
    "IAM must be opt-in"
  );
});

test("every generated IAM file is syntactically valid", async (t) => {
  const root = await projectWithIam(t);
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      return e.isDirectory() ? walk(full) : full.endsWith(".js") ? [full] : [];
    });

  for (const file of walk(path.join(root, "src", "modules"))) {
    assert.doesNotThrow(
      () => new vm.Script(fs.readFileSync(file, "utf8"), { filename: file }),
      `${path.relative(root, file)} does not parse`
    );
  }
});

/**
 * Loads a generated file's exports by running its source in a sandboxed
 * context, the same way generators.test.js#loadGenerated does. This tests
 * behaviour against the real generated output rather than pattern-matching
 * its source text — a field *name* is not a secret, so grepping generated
 * source for "passwordHash" proves nothing (that string legitimately
 * appears in the schema, the entity and the OpenAPI read model). What
 * actually matters is that the field is not settable, not required, not
 * sortable by default, and not filterable — properties driven by the
 * `internal` flag, not by spelling.
 */
function loadGeneratedModule(file) {
  const source = fs.readFileSync(file, "utf8");
  class ValidationError extends Error {}
  const module = { exports: {} };
  const context = {
    module,
    exports: module.exports,
    require: () => ({ ValidationError }),
    console,
  };
  vm.runInNewContext(source, context);
  return module.exports;
}

test("passwordHash is never settable through a request", async (t) => {
  const root = await projectWithIam(t);
  const validators = loadGeneratedModule(
    path.join(root, "src", "modules", "users", "_generated", "validators.js")
  );

  const created = validators.validateCreateUser({
    email: "grace@example.org",
    fullName: "Grace Mushi",
    password: "correct horse battery staple",
    passwordHash: "injected-by-client",
  });
  assert.ok(!("passwordHash" in created), "passwordHash must not be settable on create");

  // Not demanded of the client either — proves it is absent from
  // REQUIRED_ON_CREATE, not merely stripped after the fact. `password` is
  // required (it is declared `inputOnly`, not `internal` — see
  // users.spec.js), so it is supplied here; this assertion is about
  // passwordHash only.
  assert.doesNotThrow(() =>
    validators.validateCreateUser({
      email: "grace@example.org",
      fullName: "Grace Mushi",
      password: "correct horse battery staple",
    })
  );

  const updated = validators.validateUpdateUser({
    userId: "u1",
    fullName: "New Name",
    passwordHash: "injected-by-client",
  });
  assert.ok(!("passwordHash" in updated), "passwordHash must not be settable on update");

  // Sorting by it is rejected...
  assert.throws(
    () => validators.validateListUsers({ sort: "passwordHash" }),
    /Cannot sort by/
  );

  // ...and filtering by it is silently ignored, not honoured.
  const { filter } = validators.validateListUsers({ passwordHash: "x" });
  assert.ok(!("passwordHash" in filter), "passwordHash must not be a usable filter");

  const swagger = fs.readFileSync(
    path.join(root, "src", "modules", "users", "_generated", "user.swagger.js"),
    "utf8"
  );
  const doc = JSON.parse(swagger.match(/\{[\s\S]*?\n \* \}/)[0].replace(/^ \* ?/gm, ""));
  assert.ok(!("passwordHash" in doc.components.schemas.CreateUserRequest.properties));
});

test("a password with surrounding whitespace survives create validation, and create/login agree on the exact string they hash and verify", async (t) => {
  // The Critical finding this guards: the generic string coercion in
  // generators/validators.js trims every settable string field by default,
  // and inputOnly fields go through that same coercion on create. Trimming
  // a password there — while hashPassword/verifyPassword
  // (templates/core/iam/passwords.js) canonicalise with NFKC only and never
  // trim — means an account created with "  correct horse battery  " hashes
  // the trimmed form but a login attempt with the same input is checked
  // against the untrimmed one: 401, forever, with nothing to explain why.
  // users.spec.js's `password` field declares `trim: false` to opt out.
  const root = await projectWithIam(t);
  const raw = "  correct horse battery  ";

  // The create side: the real generated validator for the real IAM spec.
  const validators = loadGeneratedModule(
    path.join(root, "src", "modules", "users", "_generated", "validators.js")
  );
  const created = validators.validateCreateUser({
    email: "grace@example.org",
    fullName: "Grace Mushi",
    password: raw,
  });
  assert.equal(
    created.password,
    raw,
    "a password is meaningful whitespace and must not be trimmed by the request validator"
  );

  // The login side: the users module's own requirePassword, loaded from the
  // real installed override with only its two real dependencies stubbed
  // (ValidationError and MIN_PASSWORD_LENGTH) — it must not trim either,
  // since auth/validators/index.js's validateLogin calls it directly on the
  // raw request body.
  const overridePath = path.join(root, "src", "modules", "users", "validators", "index.js");
  class ValidationError extends Error {}
  const overrideModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(overridePath, "utf8"), {
    module: overrideModule,
    exports: overrideModule.exports,
    require: (id) => {
      if (id.endsWith("_generated/validators")) return validators;
      if (id.endsWith("core/iam")) return { MIN_PASSWORD_LENGTH: 12 };
      return { ValidationError };
    },
    console,
  });
  const { requirePassword } = overrideModule.exports;
  assert.equal(
    requirePassword(raw),
    raw,
    "requirePassword must not trim — login must check exactly what create hashed"
  );

  // And the two ends actually agree: what createUser.js would hash is what
  // login would verify, byte for byte.
  const { hashPassword, verifyPassword } = require("../templates/core/iam/passwords");
  const stored = await hashPassword(created.password);
  assert.equal(await verifyPassword(requirePassword(raw), stored), true);
});

test("the extraSortable escape hatch accepts an internal field with a sensitive-looking name", async (t) => {
  // Whether a project should ever do this is its call, not the framework's:
  // the escape hatch is bounded by the `internal` flag and KNOWN_FIELD_NAMES,
  // never by a regex over the field's name.
  const root = await projectWithIam(t);
  const validators = loadGeneratedModule(
    path.join(root, "src", "modules", "users", "_generated", "validators.js")
  );

  assert.doesNotThrow(() =>
    validators.validateListUsers(
      { sort: "-passwordHash" },
      { extraSortable: ["passwordHash"] }
    )
  );
});

test("the user repository hides passwordHash by projection", async (t) => {
  const root = await projectWithIam(t);
  const repo = fs.readFileSync(
    path.join(root, "src", "modules", "users", "repositories", "userRepository.js"),
    "utf8"
  );
  assert.match(repo, /passwordHash:\s*0/, "must be excluded by default projection");
});

test("users cannot be hard-deleted", async (t) => {
  const root = await projectWithIam(t);
  const spec = require(path.join(root, "src", "modules", "users", "user.spec.js"));
  assert.ok(!spec.actions.includes("delete"), "§15.5 — archive users, never delete");
});

test("running add-iam twice is refused with guidance", async (t) => {
  const root = await projectWithIam(t);
  await assert.rejects(
    () => inScratch(root, () => addIam({})),
    /already installed/i
  );
});

test("add-iam outside a project fails with an actionable message", async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-noproj-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  await assert.rejects(
    () => inScratch(scratch, () => addIam({})),
    /Not inside a kimepop project/
  );
});

/* ---------- Defect 3: --force must mean one consistent thing ---------- */

test("add-iam is refused (and touches nothing) on a plain re-run over an installed project", async (t) => {
  const root = await projectWithIam(t);
  const specPath = path.join(root, "src", "modules", "users", "user.spec.js");
  const before = fs.readFileSync(specPath, "utf8");

  await assert.rejects(() => inScratch(root, () => addIam({})), /already installed/i);

  assert.equal(fs.readFileSync(specPath, "utf8"), before, "a refused run must not touch the spec");
});

test("add-iam --force overwrites the spec AND the authored overrides consistently", async (t) => {
  const root = await projectWithIam(t);
  const specPath = path.join(root, "src", "modules", "users", "user.spec.js");
  const createUserPath = path.join(root, "src", "modules", "users", "use-cases", "createUser.js");

  const editedSpec = `${fs.readFileSync(specPath, "utf8")}\n// developer edit\n`;
  fs.writeFileSync(specPath, editedSpec);
  const editedCreateUser = "// hand edit — must not survive --force\nmodule.exports = () => {};\n";
  fs.writeFileSync(createUserPath, editedCreateUser);

  await inScratch(root, () => addIam({ force: true }));

  // Before the fix, --force clobbered only the spec (unconditional
  // copyFileSync) while renderDirectory/applySpec were still hardcoded to
  // force:false, so createUser.js — an ordinary authored file — survived.
  // That was "the opposite of what --force promises": it wiped the one file
  // developers are told to edit while protecting everything else. --force
  // must now treat both the same way.
  assert.notEqual(
    fs.readFileSync(specPath, "utf8"),
    editedSpec,
    "--force must re-copy the preset spec"
  );
  const restoredCreateUser = fs.readFileSync(createUserPath, "utf8");
  assert.notEqual(
    restoredCreateUser,
    editedCreateUser,
    "--force must also re-apply the preset's authored overrides, not just the spec"
  );
  assert.match(
    restoredCreateUser,
    /hashPassword/,
    "the restored file must be the preset's special override, not applySpec's generic createUser"
  );

  // applySpec's own generic repository template (templates/module/
  // repositories/<entity>Repository.js.ejs) also owns this same file path.
  // Re-applying the override last, always forced, is what stops --force
  // from silently replacing the projected repository with the generic one.
  const repoSource = fs.readFileSync(
    path.join(root, "src", "modules", "users", "repositories", "userRepository.js"),
    "utf8"
  );
  assert.match(
    repoSource,
    /passwordHash:\s*0/,
    "--force must not regress the projection back to the generic repository template"
  );
});

/* ---------- Defect 5: email casing must be normalised at the schema level ---------- */

test("the generated user schema normalises email casing on every write path", async (t) => {
  const root = await projectWithIam(t);
  const schemaSource = fs.readFileSync(
    path.join(root, "src", "modules", "users", "_generated", "schema.js"),
    "utf8"
  );

  const emailField = schemaSource.match(/email:\s*\{[^}]*\}/);
  assert.ok(emailField, "the generated schema must declare an email field");
  assert.match(
    emailField[0],
    /lowercase:\s*true/,
    "schema-level lowercase — so updateUser (which never lowercases) still normalises"
  );
  assert.match(
    emailField[0],
    /trim:\s*true/,
    "schema-level trim — so a client sending whitespace still normalises"
  );
});

/* ---------- Task 7: the auth HTTP surface installs alongside IAM ---------- */

test("the auth module is installed and exposes basePath auth", async (t) => {
  const root = await projectWithIam(t);
  const indexPath = path.join(root, "src", "modules", "auth", "index.js");

  assert.ok(fs.existsSync(indexPath), "auth module missing");
  assert.match(fs.readFileSync(indexPath, "utf8"), /basePath:\s*"auth"/);
});

test("the auth module has no spec, so doctor does not treat it as generated", async (t) => {
  const root = await projectWithIam(t);
  const { failed, report } = await runDoctor(root);

  // The real behaviour this test is named for: doctor's collect() walks
  // src/modules, finds no spec file under auth/, and simply skips it —
  // rather than reporting a spec error or failing the run. Asserting that
  // a filename is absent (the previous version of this test) proves
  // nothing: nothing in the codebase can ever write auth/*.spec.js in the
  // first place. This exercises collect() through the public `doctor()`
  // entry point instead, on a project where auth really is installed
  // alongside users/roles/sessions.
  assert.equal(failed, false, "doctor must exit 0 with the auth module present");
  assert.doesNotMatch(
    report,
    /Module: auth\b/,
    "auth has no spec and must not be collected as a module"
  );

  // Not vacuous: doctor DOES collect and report the sibling modules that
  // do have a spec, so the absence of "Module: auth" above reflects
  // collect() actually skipping it, not doctor failing to walk modulesDir
  // at all.
  assert.match(report, /Module: users\b/);
  assert.match(report, /Module: roles\b/);
  assert.match(report, /Module: sessions\b/);
});

/* ---------- Task 7: users can be suspended through the status endpoint ---------- */

test("an IAM project can suspend a user through PATCH /users/:userId/status", async (t) => {
  // Task 6 made the generic PATCH refuse `status`, so without this task an
  // administrator would have no way left to suspend a user: users.spec.js
  // must declare the changeStatus action, and the users use-case barrel
  // (an authored override — see overrides/users/use-cases/index.js) must
  // wire changeUserStatus and inject the assertCanAccessUser policy the way
  // the generic generator now does for every single-record use case.
  const root = await projectWithIam(t);

  const spec = require(path.join(root, "src", "modules", "users", "user.spec.js"));
  assert.ok(spec.actions.includes("changeStatus"), "users.spec.js must declare changeStatus");

  const index = fs.readFileSync(
    path.join(root, "src", "modules", "users", "use-cases", "index.js"),
    "utf8"
  );
  assert.match(index, /changeUserStatus/, "the use-case barrel must wire changeUserStatus");
  assert.match(index, /assertCanAccessUser/, "the use-case barrel must inject the user policy");

  const validators = loadGeneratedModule(
    path.join(root, "src", "modules", "users", "_generated", "validators.js")
  );
  assert.equal(
    typeof validators.validateChangeUserStatus,
    "function",
    "the generated validators must export validateChangeUserStatus"
  );

  const doctorResult = await runDoctor(root);
  assert.equal(doctorResult.failed, false, "doctor must pass once changeStatus is wired");
});

test("the roles use-case barrel injects the role access policy like the generator now does", async (t) => {
  // Task 4 changed generateUseCaseIndex to inject assertCanAccess<S> into
  // every single-record use case (find, list, update, archive, restore,
  // delete). The roles override barrel predates that and must be updated
  // to match, or roles' update/archive/restore/delete/find/list use cases
  // — which are generated fresh with the new signature — would be called
  // with a missing assertCanAccessRole dependency.
  const root = await projectWithIam(t);
  const index = fs.readFileSync(
    path.join(root, "src", "modules", "roles", "use-cases", "index.js"),
    "utf8"
  );
  assert.match(index, /assertCanAccessRole/, "the roles barrel must inject the role policy");
});
