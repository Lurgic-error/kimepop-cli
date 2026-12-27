const path = require("path");
const fs = require("fs");

const { loadSpec, resolveProject, UserError } = require("../utils/project");
const { renderDirectory } = require("../utils/fs");
const { applySpec, assertReviewProtection } = require("./generate");
const { applyProjectConfig } = require("./applyProjectConfig");
const { emitPermissionRegistry } = require("./emitPermissionRegistry");
const { refreshCrossModuleDerived } = require("./emitReferencedBy");
const { reportManifest, dim, bold } = require("../utils/report");

const PRESET_DIR = path.join(__dirname, "..", "templates", "presets", "iam");

/** Module name -> the spec file that defines it. */
const MODULES = Object.freeze({
  users: "users.spec.js",
  roles: "roles.spec.js",
  sessions: "sessions.spec.js",
});

/**
 * The one role every project needs on day one, so a freshly installed
 * system has someone who can sign in and grant everyone else access.
 * `kimepop seed-iam` (Task 9) reads this file to know which roles to create
 * in the database rather than hardcoding them in the seed script itself —
 * so role definitions live in git, in a project owner's own repo, and get
 * reviewed like any other change instead of being baked into the CLI.
 *
 * Authored, not derived: written once below, under seed/ rather than
 * _generated/, so a project owner can edit or add roles here and a later
 * `kimepop add-iam` (without --force) never clobbers the edit.
 */
const DEFAULT_ROLES_SEED = Object.freeze([
  Object.freeze({
    name: "administrator",
    description: "Full access to every module.",
    permissions: ["*"],
    isSystem: true,
  }),
]);

/**
 * `kimepop add-iam`
 *
 * Installs users, roles and sessions as ordinary generated modules, plus the
 * hand-written auth module. Opt-in: a project that never runs this behaves
 * exactly as it did before.
 *
 * `applySpec` generates first, then the preset overrides are copied on top,
 * always forced, so the override always has the final say over its files —
 * whether they didn't exist yet (a fresh install) or applySpec just
 * refreshed them generically (a `--force` re-run over an already-installed
 * project). See the ordering note above the overrides call below.
 */
module.exports = async function addIam(options = {}) {
  const project = resolveProject();
  assertReviewProtection(project, null, true);
  const pkg = path.join(project.root, "package.json");
  const sql = fs.existsSync(pkg) && JSON.parse(fs.readFileSync(pkg,"utf8")).kimepop?.database;

  const installed = [...Object.keys(MODULES), "auth"].filter((name) =>
    fs.existsSync(path.join(project.modulesDir, name))
  );
  if (installed.length && !options.force) {
    throw new UserError(
      `IAM is already installed (found ${installed.join(", ")}).\n` +
        "Edit the module specs and run `kimepop generate` to re-apply them."
    );
  }

  const manifest = { written: [], skipped: [], overwritten: [], rerendered: [] };

  const account = require("./upgradeIam");
  const changes = account.plan(project.root,true);

  await applyProjectConfig({
    root: project.root,
    dryRun: options.dryRun,
    manifest,
  });

  const force = Boolean(options.force);
  if (!options.dryRun) account.apply(project.root,changes);
  for (const {name} of changes) manifest.overwritten.push(name);

  for (const [moduleName, specFile] of Object.entries(MODULES)) {
    const moduleDir = path.join(project.modulesDir, moduleName);
    const rawSpec = loadSpec(path.join(PRESET_DIR, specFile));
    const specPath = path.join(moduleDir, `${rawSpec.name}.spec.js`);
    const specRelative = path.relative(project.root, specPath);
    const specExists = fs.existsSync(specPath);

    // §4 — the spec is the file developers are told to edit. --force is the
    // only thing allowed to clobber it; a plain re-run must leave it alone,
    // the same way applySpec leaves every other authored file alone.
    if (!specExists || force) {
      if (!options.dryRun) {
        fs.mkdirSync(moduleDir, { recursive: true });
        fs.copyFileSync(path.join(PRESET_DIR, specFile), specPath);
      }
      manifest[specExists ? "overwritten" : "written"].push(specRelative);
    } else {
      manifest.skipped.push(specRelative);
    }

    const { manifest: generated } = await applySpec({
      moduleDir,
      rawSpec,
      specPath,
      dryRun: options.dryRun,
      force,
      project,
    });

    manifest.written.push(...generated.written);
    manifest.skipped.push(...generated.skipped);
    manifest.overwritten.push(...generated.overwritten);
    manifest.rerendered.push(...(generated.rerendered || []));

    // Overrides last, and always forced: they are the authoritative source
    // for their files, not merely "whichever version got written first". On
    // a fresh install applySpec above wrote the generic templated version
    // (repositories/<entity>Repository.js, use-cases/createUser.js, ...)
    // because nothing existed yet; here the preset's special version — the
    // one with the projection, the password hashing, the isSystem guard —
    // overwrites it unconditionally. Under a plain (non-force) re-run this
    // whole loop is unreachable (the "already installed" guard above throws
    // first), so this unconditional overwrite never touches a real user
    // edit; under --force it is exactly what makes force mean one
    // consistent thing instead of "the spec, but nothing else."
    const overrides = path.join(PRESET_DIR, "overrides", moduleName);
    if (fs.existsSync(overrides)) {
      await renderDirectory(overrides, moduleDir, {}, {
        dryRun: options.dryRun,
        force: true,
        manifest,
        root: project.root,
      });
    }
  }

  // §15.2/§23 — the seed source of truth for roles Task 9's `seed-iam` will
  // create. Write-once, exactly like the spec file above: a plain re-run of
  // this command is refused before it gets here (the "already installed"
  // guard at the top), so this only ever fires on a fresh install or a
  // deliberate --force.
  const seedPath = path.join(project.modulesDir, "roles", "seed", "roles.json");
  const seedRelative = path.relative(project.root, seedPath);
  const seedExists = fs.existsSync(seedPath);
  if (!seedExists || force) {
    if (!options.dryRun) {
      fs.mkdirSync(path.dirname(seedPath), { recursive: true });
      fs.writeFileSync(seedPath, `${JSON.stringify(DEFAULT_ROLES_SEED, null, 2)}\n`);
    }
    manifest[seedExists ? "overwritten" : "written"].push(seedRelative);
  } else {
    manifest.skipped.push(seedRelative);
  }

  // The auth module is hand-written, not generated: it has no spec, and its
  // routes cannot come from buildMakeRoutes (login must be anonymous).
  //
  // `force` here is the same `Boolean(options.force)` used for every module
  // loop above, not a hardcoded literal. `--force` is documented (see the
  // comment above the overrides call) to mean one consistent thing across
  // this whole command: a forced re-run refreshes every installed file,
  // generated and authored alike, rather than refreshing users/roles/
  // sessions while silently leaving a stale auth module behind to drift out
  // of sync with whatever `authServices` shape a later kimepop release
  // expects. On a fresh install `force` being false here is harmless — none
  // of these files exist yet, so renderDirectory writes them regardless.
  await renderDirectory(
    path.join(PRESET_DIR, "auth"),
    path.join(project.modulesDir, "auth"),
    {},
    { dryRun: options.dryRun, force, manifest, root: project.root }
  );

  // Emit the registry immediately so the project passes `kimepop doctor`
  // right after installation rather than only after the next `kimepop
  // generate`. Built from every spec in the project (not just the three
  // just installed) so a project that already had modules before add-iam
  // ran gets their permissions folded in too. `src/modules/roles` was just
  // created above, so this always actually writes.

  // The IAM modules are modules like any other: what refers to them is part
  // of every module's cross-module derived files (design §2). The three just
  // applied wrote their own, so they are skipped here.
  await refreshCrossModuleDerived(project, {
    dryRun: options.dryRun,
    manifest,
    skip: Object.keys(MODULES),
  });

  await emitPermissionRegistry(project, { dryRun: options.dryRun, manifest });

  reportManifest({
    title: "Identity and access management",
    manifest,
    dryRun: options.dryRun,
    next: [
      "npm install             install account policy dependencies",
      ...(sql ? [
        "npm run migrate         initialize the SQL document tables",
        "Configure AUTH_MODE=jwt, JWT_SECRET (32+ random bytes) and KIMEPOP_ACCOUNT_POLICY={} before starting.",
      ] : []),
      "kimepop seed-iam        read administrator password on stdin, set IAM_ADMIN_EMAIL",
      "npm run dev             users, roles and sessions are already mounted",
      "Routes: /api/v1/users, /api/v1/roles, /api/v1/sessions",
      "Routes: /api/v1/auth/login, /refresh, /logout, /me, /change-password",
    ],
  });

  // reportManifest only prints a count of authored files it left alone
  // ("kept N authored file(s) untouched") — enough for the other commands
  // that share it, but not here: with --force now touching the auth module
  // too, an operator re-running this without --force deserves to see
  // exactly which paths were left on a possibly-stale version, not just how
  // many. Listed here rather than folded into the shared reportManifest
  // helper, which other commands also call and which this task does not
  // otherwise touch.
  if (manifest.skipped.length) {
    console.log(`${bold("Left untouched (authored, kept as-is)")}`);
    for (const file of manifest.skipped) console.log(`  ${dim(file)}`);
    console.log("");
  }
};
