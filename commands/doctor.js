const fs = require("fs");
const path = require("path");

const {
  resolveProject,
  findSpecFile,
  loadModuleSpec,
  collectModuleSpecs,
} = require("../utils/project");
const { generateSchema, indexNameCollisions } = require("../generators/schema");
const { generateValidators } = require("../generators/validators");
const { actionRoutePath } = require("../templates/core/utils/actionRoutes");
const { generateEvents } = require("../generators/events");
const { generateActionRegistry } = require("../generators/actionRegistry");
const {
  generateReferences,
  generateReferencedBy,
  generateCopySync,
  hasReferenceChecks,
  hasReferenceGuards,
} = require("../generators/references");
const { hasCopySync, targetPublishesSyncEvent } = require("../utils/references");
const { generatePermissions } = require("../generators/permissions");
const { generateFieldRules } = require("../generators/fieldRules");
const { generateSwagger } = require("../generators/swagger");
const { controllerList } = require("../generators/controllers");
const {
  generateEntityFixture,
  generateEntityTest,
  generateValidatorTest,
  generateRoutesTest,
  generateEventsTest,
  generateActionsTest,
} = require("../generators/tests");
const { CROSS_MODULE_DERIVED } = require("./emitReferencedBy");
const {
  generatePermissionRegistry,
  REGISTRY_SOURCE_LABEL,
} = require("../generators/permissionRegistry");
const { generatedBanner } = require("../utils/fs");
const { standardKeys, lookupAction } = require("../utils/customActions");
const { green, red, yellow, dim, bold } = require("../utils/report");
const { loadProjectConfig, CORE_ACTOR_FIELDS } = require("../utils/projectConfig");
const {
  generateActorSnapshotData,
  generateActorSwagger,
} = require("../generators/actorSnapshot");
// Wildcard semantics ("*", "resource:*") already live in authorize()'s
// hasPermission (CLAUDE.md's "one derivation, one place") — reused here
// rather than re-parsed with a second string-matching rule. This file has
// no dependencies of its own (no mongoose/express/jsonwebtoken), so
// requiring it from the generator side does not violate the generator's
// dependency-free rule — see utils/spec.js's require of
// templates/core/utils/inflection for the same pattern.
const { hasPermission } = require("../templates/core/utils/authorize");
const { stripComments } = require("../utils/codemods/shared");

/**
 * `kimepop doctor` — the §23 acceptance checklist as an executable command.
 *
 * Every check maps to a rule in the enterprise standard, so "is this module
 * acceptable?" stops being a review conversation and becomes a command that
 * either passes or names the file to fix.
 */

const CHECKS = [];
const check = (id, section, description, run) =>
  CHECKS.push({ id, section, description, run });

/* ---------- project-level ---------- */

check("project.skeleton", "§20", "App skeleton is present", (ctx) => {
  const required = [
    "src/app.js",
    "src/index.js",
    "src/db.js",
    "src/config/index.js",
    "src/middleware/authenticate.js",
    "src/middleware/errorHandler.js",
    "src/modules/index.js",
  ];
  const missing = required.filter(
    (rel) => !fs.existsSync(path.join(ctx.project.root, rel))
  );
  return missing.length
    ? { ok: false, detail: `missing ${missing.join(", ")}` }
    : { ok: true };
});

check("project.env", "§20", ".env is not committed", (ctx) => {
  const gitignore = path.join(ctx.project.root, ".gitignore");
  if (!fs.existsSync(gitignore)) {
    return { ok: false, detail: "no .gitignore" };
  }
  const body = fs.readFileSync(gitignore, "utf8");
  return body.includes(".env")
    ? { ok: true }
    : { ok: false, detail: ".gitignore does not exclude .env" };
});

check("project.actor", "§7.2", "Actor snapshot matches kimepop.config.js", (ctx) => {
  const dataFile = path.join(ctx.project.root, "src", "core", "_generated", "actorSnapshot.js");
  if (!fs.existsSync(dataFile)) {
    return { ok: false, detail: "no generated actor snapshot — run `kimepop generate`" };
  }

  const swaggerFile = path.join(
    ctx.project.root,
    "src",
    "docs",
    "_generated",
    "actor.swagger.js"
  );
  if (!fs.existsSync(swaggerFile)) {
    return {
      ok: false,
      detail: "no generated actor OpenAPI schema — run `kimepop generate`",
    };
  }

  let actor;
  try {
    ({ actor } = loadProjectConfig(ctx.project.root));
  } catch (error) {
    return { ok: false, detail: error.message };
  }

  const expectedData = generateActorSnapshotData(actor);
  if (fs.readFileSync(dataFile, "utf8") !== expectedData) {
    return {
      ok: false,
      detail: "stale or hand-edited — run `kimepop generate`",
    };
  }

  // Both files are derived from the same config, so both must be checked —
  // deleting only the swagger file leaves every module's createdBy $ref-ing
  // an ActorSnapshot schema that no longer exists in the served document.
  const expectedSwagger = generatedBanner("js", "kimepop.config.js") + generateActorSwagger(actor);
  if (fs.readFileSync(swaggerFile, "utf8") !== expectedSwagger) {
    return {
      ok: false,
      detail: "actor OpenAPI schema is stale or hand-edited — run `kimepop generate`",
    };
  }

  const declared = actor.map((f) => f.name);
  return {
    ok: true,
    detail: declared.length
      ? `${CORE_ACTOR_FIELDS.length} core + ${declared.join(", ")}`
      : `${CORE_ACTOR_FIELDS.length} core fields`,
  };
});

check("project.permissions", "§15.2", "Roles grant only defined permissions", (ctx) => {
  const rolesDir = path.join(ctx.project.modulesDir, "roles");
  if (!fs.existsSync(rolesDir)) return { ok: true, detail: "IAM not installed" };

  const registryPath = path.join(rolesDir, "_generated", "permissions.registry.js");
  if (!fs.existsSync(registryPath)) {
    return { ok: false, detail: "no permission registry — run `kimepop generate`" };
  }

  // Same "regenerate in memory and compare" design as generated.current and
  // project.actor above, not merely "does the file exist" — a registry left
  // over from before a module was added, renamed or removed would otherwise
  // validate roles against yesterday's permission list: passing a
  // permission that no longer exists, or failing one that does.
  //
  // Built via collectModuleSpecs(ctx.project, { resolveRefs: false }) — the exact same full-tree
  // walk `commands/emitPermissionRegistry.js` uses to write the file in the
  // first place — rather than re-deriving the spec set from ctx.modules
  // (doctor's own, separately-walked, per-module check state). Two walks
  // that happen to agree today is the coupling CLAUDE.md warns about: one
  // walk changing shape out from under the other would make `generate`
  // write X while `doctor` expects Y.
  const expected =
    generatedBanner("js", REGISTRY_SOURCE_LABEL) +
    generatePermissionRegistry(collectModuleSpecs(ctx.project, { resolveRefs: false }), ctx.project.root);
  const onDisk = fs.readFileSync(registryPath, "utf8");
  if (onDisk !== expected) {
    return {
      ok: false,
      detail: "permission registry is stale or hand-edited — run `kimepop generate`",
    };
  }

  delete require.cache[require.resolve(registryPath)];
  const { ALL_PERMISSIONS } = require(registryPath);

  if (!ALL_PERMISSIONS.length) {
    // Nothing to validate a role's grants against yet (no module defines a
    // permission). `ALL_PERMISSIONS.some(...)` over an empty array is
    // always false, so without this a shipped `permissions: ["*"]`
    // administrator role — which grants everything that exists, and
    // nothing exists yet — would be reported as granting an unknown
    // permission ("no module defines: *"). That's actively misleading, not
    // merely unhelpful, so this is checked before any role is examined.
    return { ok: true, detail: "no permissions defined yet" };
  }

  const seedPath = path.join(rolesDir, "seed", "roles.json");
  const seedRelative = path.relative(ctx.project.root, seedPath);
  if (!fs.existsSync(seedPath)) {
    return { ok: true, detail: `${ALL_PERMISSIONS.length} permissions defined` };
  }

  // seed/roles.json is the one hand-authored file this check exists to
  // police, so a wrong shape is the expected kind of input, not an exotic
  // one — it must be reported like any other failed check, never thrown.
  // A throw here would abort the *entire* doctor run (see the project-level
  // check loop below, which now guards against exactly that), silently
  // skipping every remaining project and module check.
  let roles;
  try {
    roles = JSON.parse(fs.readFileSync(seedPath, "utf8"));
  } catch (error) {
    return { ok: false, detail: `${seedRelative} is not valid JSON — ${error.message}` };
  }

  if (!Array.isArray(roles)) {
    return {
      ok: false,
      detail: `${seedRelative} must be a JSON array of roles — got ${
        roles === null ? "null" : typeof roles
      }`,
    };
  }

  const unknown = new Set();
  for (const role of roles) {
    if (!role || typeof role !== "object" || Array.isArray(role)) {
      return {
        ok: false,
        detail: `${seedRelative} contains a role entry that is not an object`,
      };
    }

    const permissions = role.permissions;
    if (permissions === undefined) continue;
    if (!Array.isArray(permissions)) {
      return {
        ok: false,
        detail: `${seedRelative}: role "${role.name ?? "?"}" has a non-array "permissions" field`,
      };
    }

    for (const permission of permissions) {
      if (typeof permission !== "string") {
        return {
          ok: false,
          detail: `${seedRelative}: role "${role.name ?? "?"}" grants a non-string permission`,
        };
      }
      // Does granting this permission actually reach at least one
      // permission the registry defines? hasPermission already knows how to
      // read "*" and "resource:*" — asking it this way validates a role's
      // grant without this check re-implementing that wildcard shape itself.
      const grantsSomethingReal = ALL_PERMISSIONS.some((real) =>
        hasPermission([permission], real)
      );
      if (!grantsSomethingReal) unknown.add(permission);
    }
  }

  return unknown.size
    ? { ok: false, detail: `no module defines: ${[...unknown].sort().join(", ")}` }
    : { ok: true, detail: `${ALL_PERMISSIONS.length} permissions defined` };
});

check("project.modules", "§4.1", "At least one module exists", (ctx) =>
  ctx.modules.length
    ? { ok: true, detail: ctx.modules.map((m) => m.name).join(", ") }
    : { ok: false, detail: "no modules under src/modules" }
);

/**
 * The auth module is hand-written and has no spec (see its own index.js
 * comment), so `collect()` below skips it entirely and it gets none of the
 * §23 acceptance checks every other module gets — not "every route carries
 * a permission", not "no console.* in module code", nothing. Its routes are
 * also the one deliberate place in the framework where an endpoint is
 * reachable without authentication, so that blind spot matters most right
 * here. This is a narrow, shape-specific acceptance check for that one known
 * file — not a general framework for spec-less modules; drift checking
 * (comparing against a spec) does not apply because there is no spec to
 * drift from.
 */
const AUTH_ROUTES = Object.freeze([
  { method: "post", path: "/login", anonymous: true },
  { method: "post", path: "/refresh", anonymous: true },
  { method: "post", path: "/logout", anonymous: false },
  { method: "get", path: "/me", anonymous: false },
  { method: "post", path: "/change-password", anonymous: false },
]);

check(
  "project.auth.routes",
  "§15.1",
  "Auth routes are anonymous only where required",
  (ctx) => {
    const authIndex = path.join(ctx.project.modulesDir, "auth", "index.js");
    if (!fs.existsSync(authIndex)) return { ok: true, detail: "auth module not installed" };

    const routesFile = path.join(ctx.project.modulesDir, "auth", "routes", "authRoutes.js");
    if (!fs.existsSync(routesFile)) {
      return { ok: false, detail: "no routes/authRoutes.js" };
    }
    const body = fs.readFileSync(routesFile, "utf8");

    const registered = (body.match(/router\.(get|post|put|patch|delete)\(/g) || []).length;
    if (registered !== AUTH_ROUTES.length) {
      return {
        ok: false,
        detail: `expected exactly ${AUTH_ROUTES.length} routes, found ${registered}`,
      };
    }

    const problems = [];
    for (const { path: routePath, anonymous } of AUTH_ROUTES) {
      const idx = body.indexOf(`"${routePath}"`);
      if (idx === -1) {
        problems.push(`missing route ${routePath}`);
        continue;
      }
      const end = body.indexOf(");", idx);
      const block = end === -1 ? body.slice(idx) : body.slice(idx, end);
      const hasAuthenticate = /\bauthenticate\b/.test(block);
      if (anonymous && hasAuthenticate) {
        problems.push(`${routePath} must be reachable without authenticate`);
      }
      if (!anonymous && !hasAuthenticate) {
        problems.push(`${routePath} is missing authenticate`);
      }
    }

    return problems.length
      ? { ok: false, detail: problems.join("; ") }
      : { ok: true, detail: `${AUTH_ROUTES.length} routes, login/refresh anonymous` };
  }
);

/** Shared by the per-module no.console check and the spec-less one below —
 * §19.1 applies to a module's code whether or not it has a spec. */
function findConsoleOffenders(dir) {
  const offenders = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules") continue;
        walk(full);
      } else if (entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) {
        if (/\bconsole\.(log|error|warn|info)\s*\(/.test(fs.readFileSync(full, "utf8"))) {
          offenders.push(path.relative(dir, full));
        }
      }
    }
  };
  walk(dir);
  return offenders;
}

check(
  "project.specless.noConsole",
  "§19.1",
  "No console.* in spec-less module code",
  (ctx) => {
    if (!fs.existsSync(ctx.project.modulesDir)) return { ok: true };
    const offenders = [];
    for (const entry of fs.readdirSync(ctx.project.modulesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(ctx.project.modulesDir, entry.name);
      if (findSpecFile(dir)) continue; // has a spec — covered by the per-module check
      offenders.push(
        ...findConsoleOffenders(dir).map((f) => path.join(entry.name, f))
      );
    }
    return offenders.length
      ? { ok: false, level: "warn", detail: offenders.join(", ") }
      : { ok: true };
  }
);

check("operationIds.unique", "§22.1", "OpenAPI operationIds are unique", (ctx) => {
  // swagger-ui and every client generator key operations by operationId, so
  // two modules emitting the same one silently shadow each other.
  const seen = new Map();
  for (const m of ctx.modules) {
    const dir = path.join(m.dir, "_generated");
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".swagger.js"))) {
      const body = fs.readFileSync(path.join(dir, file), "utf8");
      for (const [, id] of body.matchAll(/operationId:\s*(\w+)/g)) {
        if (!seen.has(id)) seen.set(id, []);
        seen.get(id).push(m.name);
      }
    }
  }
  const duplicates = [...seen].filter(([, owners]) => owners.length > 1);
  return duplicates.length
    ? {
        ok: false,
        detail: `duplicated: ${duplicates
          .map(([id, owners]) => `${id} (${owners.join(", ")})`)
          .join("; ")}`,
      }
    : { ok: true, detail: `${seen.size} operations` };
});

/* ---------- per-module ---------- */

const MODULE_CHECKS = [];
const moduleCheck = (id, section, description, run) =>
  MODULE_CHECKS.push({ id, section, description, run });

moduleCheck("spec", "§25", "Has a module spec", (m) =>
  m.specPath ? { ok: true } : { ok: false, detail: "no <entity>.spec.js" }
);

moduleCheck("mounted", "§4.1", "Exports a build function and a basePath", (m) => {
  const indexPath = path.join(m.dir, "index.js");
  if (!fs.existsSync(indexPath)) {
    return { ok: false, detail: "no index.js — the registry will skip it" };
  }
  const body = fs.readFileSync(indexPath, "utf8");
  return /basePath\s*:/.test(body)
    ? { ok: true }
    : { ok: false, detail: "index.js does not export basePath" };
});

moduleCheck("submodule.mount", "§4.2", "Sub-modules mount before the module's own routes", (m) => {
  // Express matches in registration order: a parent's /:id registered first
  // swallows /<child>/... as an identifier.
  //
  // This is a textual check, not a runtime one: the generator cannot require
  // a project's express to build the router and inspect its stack. It looks
  // for the two mount calls kimepop writes, in order, after removing
  // comments so a commented-out mount does not count. Code that mounts the
  // same routes some other way is reported and must be checked by eye.
  const hasSubModules = fs
    .readdirSync(m.dir, { withFileTypes: true })
    .some((entry) => entry.isDirectory() && findSpecFile(path.join(m.dir, entry.name)));
  if (!hasSubModules) return { ok: true };

  const indexPath = path.join(m.dir, "index.js");
  if (!fs.existsSync(indexPath)) return { ok: true }; // `mounted` reports it
  const body = stripComments(fs.readFileSync(indexPath, "utf8"));
  const own = body.lastIndexOf("routes.use(ownRoutes)");
  const subMount = "routes.use(`/${built.basePath}`";
  let lastSub = -1;
  for (let i = body.indexOf(subMount); i !== -1; i = body.indexOf(subMount, i + 1)) {
    lastSub = i;
  }
  return own !== -1 && lastSub !== -1 && own > lastSub
    ? { ok: true }
    : {
        ok: false,
        detail:
          "sub-modules mount after this module's /:id route — run `kimepop upgrade` " +
          "(or mount them by hand if upgrade listed it as a manual edit)",
      };
});

moduleCheck("generated.current", "§25", "Generated files match the spec", (m) => {
  if (!m.spec) return { ok: false, detail: "spec did not load" };

  const expected = {
    "_generated/schema.js": generateSchema,
    "_generated/fieldRules.js": generateFieldRules,
    "_generated/validators.js": generateValidators,
    "_generated/events.js": generateEvents,
    "_generated/permissions.js": generatePermissions,
    "_generated/actions.js": generateActionRegistry,
    "_generated/references.js": generateReferences,
    "_generated/copySync.js": generateCopySync,
    [`_generated/${m.spec.naming.camelSingular}.swagger.js`]: generateSwagger,
    // tests/_generated is derived too (CLAUDE.md's table), so drift there is
    // just as silent as under _generated/.
    "tests/_generated/entityFixture.js": generateEntityFixture,
    "tests/_generated/entity.test.js": generateEntityTest,
    "tests/_generated/validators.test.js": generateValidatorTest,
    "tests/_generated/routes.test.js": generateRoutesTest,
    "tests/_generated/events.test.js": generateEventsTest,
    "tests/_generated/actions.test.js": generateActionsTest,
    // The files that follow *other* modules' specs — the guard, its derived
    // test and docs/API.md — are read from the list the writers use, so a
    // fourth one cannot be written by a command and checked by nothing
    // (commands/emitReferencedBy.js).
    ...Object.fromEntries(
      CROSS_MODULE_DERIVED.map(({ relative, generate }) => [relative, generate])
    ),
  };

  const stale = [];
  for (const [rel, generator] of Object.entries(expected)) {
    const file = path.join(m.dir, rel);
    if (!fs.existsSync(file)) {
      stale.push(`${rel} (missing)`);
      continue;
    }
    const onDisk = fs.readFileSync(file, "utf8");
    const banner = generatedBanner(
      rel.endsWith(".md") ? "md" : "js",
      path.basename(m.specPath)
    );
    if (onDisk !== banner + generator(m.spec)) stale.push(rel);
  }

  return stale.length
    ? {
        ok: false,
        detail: `stale or hand-edited: ${stale.join(", ")} — run \`kimepop generate ${m.name}\``,
      }
    : { ok: true };
});

moduleCheck("actions.files", "§9", "Every custom action has its authored files", (m) => {
  if (!m.spec) return { ok: false, detail: "spec did not load" };
  const actions = m.spec.customActions || [];
  if (!actions.length) return { ok: true };
  const missing = actions
    .flatMap((a) => [
      `actions/${a.name}/${a.name}.hook.js`,
      `actions/${a.name}/${a.key}.js`,
      `actions/${a.name}/${a.key}Controller.js`,
    ])
    .filter((rel) => !fs.existsSync(path.join(m.dir, rel)));
  return missing.length
    ? { ok: false, detail: `missing ${missing.join(", ")} — run \`kimepop generate\`` }
    : { ok: true, detail: `${actions.length} custom action${actions.length === 1 ? "" : "s"}` };
});

moduleCheck("actions.routes", "§11", "Routes file passes the custom actions", (m) => {
  if (!m.spec) return { ok: false, detail: "spec did not load" };
  if (!(m.spec.customActions || []).length) return { ok: true };
  // routes/<c>Routes.js is authored, so a module scaffolded before 3.2.0
  // never hands _generated/actions.js to buildMakeRoutes and every declared
  // action is silently unrouted. Textual, comments stripped, like the §4.2
  // mount check.
  const rel = `routes/${m.spec.naming.camelSingular}Routes.js`;
  const file = path.join(m.dir, rel);
  if (!fs.existsSync(file)) return { ok: false, detail: `no ${rel}` };
  const body = stripComments(fs.readFileSync(file, "utf8"));
  return /\bactionRoutes\b/.test(body) && /\bactionControllers\b/.test(body)
    ? { ok: true }
    : { ok: false, detail: "routes file does not pass custom actions — run `kimepop upgrade`" };
});

moduleCheck("routes.permissions", "§15.2", "Every route carries a permission", (m) => {
  if (!m.spec) return { ok: false, detail: "spec did not load" };
  const missing = Object.entries(m.spec.permissions).filter(
    ([, value]) => !value
  );
  return missing.length
    ? { ok: false, detail: `no permission for ${missing.map(([k]) => k).join(", ")}` }
    : { ok: true, detail: `${Object.keys(m.spec.permissions).length} permissions` };
});

moduleCheck("model.indexes", "§7.6", "Model applies the base index set", (m) => {
  const modelDir = path.join(m.dir, "models");
  if (!fs.existsSync(modelDir)) return { ok: false, detail: "no models/" };
  const files = fs.readdirSync(modelDir).filter((f) => f.endsWith(".js"));
  const applied = files.some((f) =>
    /apply\w+Indexes\s*\(/.test(fs.readFileSync(path.join(modelDir, f), "utf8"))
  );
  return applied
    ? { ok: true }
    : { ok: false, detail: "no applyXIndexes() call in models/" };
});

// MongoDB names an index after its keys unless the spec names it, and refuses
// a second, different index under a name already taken — the model then fails
// to build its indexes at startup, which no generated test would notice.
moduleCheck("model.indexNames", "§7.6", "No two indexes claim the same name", (m) => {
  if (!m.spec) return { ok: false, detail: "spec did not load" };
  const collisions = indexNameCollisions(m.spec);
  return collisions.length
    ? {
        ok: false,
        detail: `${collisions
          .map(({ name, sources }) => `"${name}" is claimed by ${sources.join(" and ")}`)
          .join("; ")} — give the spec's index an explicit options.name, or drop the one that repeats`,
      }
    : { ok: true };
});

moduleCheck("audit", "§16.3", "Lifecycle events write audit records", (m) => {
  const handlerDir = path.join(m.dir, "handlers");
  if (!fs.existsSync(handlerDir)) return { ok: false, detail: "no handlers/" };
  // Look for the call inside the middleware array, not anywhere in the file —
  // a leftover import line is not wiring.
  const wired = fs
    .readdirSync(handlerDir)
    .some((f) =>
      /middleware\s*:\s*\[[^\]]*makeAuditHandler\s*\(/s.test(
        fs.readFileSync(path.join(handlerDir, f), "utf8")
      )
    );
  return wired
    ? { ok: true }
    : {
        ok: false,
        detail: "makeAuditHandler is not in the handler middleware array",
      };
});

// A use case or controller file exports a factory function — named
// (`function build...`), anonymous/async function, or an arrow function
// (with or without `async`, with or without parens around a single
// parameter). A helper file living beside them (money.js, mappers) exports
// something else — an object literal, a `require(...)`, a class — and needs
// no barrel entry. This is deliberately about the *shape* of the export, not
// its name: narrowing to `build[A-Z]`-named functions (as an earlier version
// of this check did) silently stopped reporting any hand-written use case
// that wasn't named that way.
const FACTORY_EXPORT_PATTERN =
  /module\.exports\s*=\s*(?:async\s+)?(?:function\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/;

function exportsFactoryFunction(source) {
  return FACTORY_EXPORT_PATTERN.test(source);
}

// A generated use case's factory is always `function build<Name>({ ...deps
// }) {` (generators/useCases.js's makeFile) — simple identifiers only, never
// a nested pattern, a rename or a default. Matching that one shape (rather
// than every shape FACTORY_EXPORT_PATTERN above tolerates) keeps this
// textual and simple: a hand-rewritten use case that no longer looks like
// this is skipped, not misread.
const GENERATED_FACTORY_PATTERN =
  /module\.exports\s*=\s*(?:async\s+)?function\s*[\w$]*\s*\(\s*\{([\s\S]*?)\}\s*\)/;

function destructuredNames(paramsBlock) {
  return paramsBlock
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => /^[A-Za-z_$][\w$]*$/.test(s));
}

/**
 * The standard use-case/controller keys a module's spec does not declare.
 * `add-module` scaffolds every standard action, so a spec that later narrows
 * `actions` or sets `bulk: false` leaves the files of the ones it dropped
 * behind: authored, so never deleted for the developer, and no longer
 * anything `generate` or `upgrade` will touch.
 */
function undeclaredStandardKeys(m) {
  if (!m.spec) return new Set();
  const declared = new Set(controllerList(m.spec).map((c) => c.export));
  // The lookup is served from the registry and never had files of its own.
  const lookup = lookupAction(m.spec);
  if (lookup) declared.add(lookup.key);
  return new Set(standardKeys(m.spec.naming).filter((key) => !declared.has(key)));
}

moduleCheck("wiring", "§9", "Every use case and controller is wired", (m) => {
  // use-cases/index.js and controllers/index.js are authored, so adding an
  // action to the spec creates the files but cannot rewire the barrels.
  // Without this check that gap is silent: the route simply never appears.
  const problems = [];
  const undeclared = undeclaredStandardKeys(m);

  for (const [folder, barrelExport] of [
    ["use-cases", "Services"],
    ["controllers", "Controllers"],
  ]) {
    const dir = path.join(m.dir, folder);
    const barrel = path.join(dir, "index.js");
    if (!fs.existsSync(barrel)) {
      problems.push(`${folder}/index.js is missing`);
      continue;
    }

    const body = fs.readFileSync(barrel, "utf8");
    const orphans = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".js") && f !== "index.js")
      .filter((f) => exportsFactoryFunction(fs.readFileSync(path.join(dir, f), "utf8")))
      .map((f) => f.replace(/\.js$/, ""))
      .filter((name) => !body.includes(`"./${name}"`));

    // A file for an action the spec dropped has nothing to be wired to —
    // saying "wire them in" about it would send the developer the wrong way.
    const leftover = orphans.filter((name) => undeclared.has(name));
    const unwired = orphans.filter((name) => !undeclared.has(name));
    if (leftover.length) {
      problems.push(
        `${folder}/: ${leftover.join(", ")} are left over from actions the spec no longer declares — delete them`
      );
    }
    if (unwired.length) {
      problems.push(
        `${folder}/: ${unwired.join(", ")} not referenced by index.js — wire them in, or delete the unused files`
      );
    }

    // The controllers barrel is authored and outside the re-render group, so
    // it goes on composing controllers for actions that are gone. They are
    // never routed (no permission to authorise against), only dead weight
    // that hides the files above from the orphan test.
    if (folder === "controllers") {
      const composed = (frozenObjectKeys(body) || []).filter((key) => undeclared.has(key));
      if (composed.length) {
        problems.push(
          `controllers/index.js still composes ${composed.join(", ")} for actions the spec no longer declares — remove those entries and delete their files`
        );
      }
    }
  }

  return problems.length ? { ok: false, detail: problems.join("; ") } : { ok: true };
});

/**
 * What to do about an authored file kimepop cannot bring up to date on its
 * own. `upgrade` patches every file whose generated shape it still
 * recognises and prints the exact edit for the rest, so it is worth running
 * even where it will not finish the job — but it is not a promise that it
 * will (see the action-file wording in references.wired for the one case no
 * codemod covers at all).
 */
const UPGRADE_OR_INSTRUCTIONS =
  "run `kimepop upgrade`, which patches what it still recognises and prints the exact edit for the rest";

moduleCheck(
  "wiring.dependencies",
  "§9",
  "Every use case's destructured dependency is supplied by its barrel",
  (m) => {
    // A safety net beside references.wired and the atomic re-render group
    // in commands/generate.js (task 7 CRITICAL): those keep the barrel and
    // the use cases it calls moving together at generate time, but this
    // check is textual and generic — it would also catch the same mismatch
    // if a barrel or use case were ever hand-edited into disagreement, not
    // only a reference-wiring one.
    const dir = path.join(m.dir, "use-cases");
    const barrelPath = path.join(dir, "index.js");
    if (!fs.existsSync(dir) || !fs.existsSync(barrelPath)) return { ok: true }; // `wiring` reports it

    const barrel = stripComments(fs.readFileSync(barrelPath, "utf8"));
    const problems = [];
    // A use case for an action the spec dropped is `wiring`'s to report: it
    // is waiting to be deleted, and nothing `upgrade` does would supply it.
    const undeclared = undeclaredStandardKeys(m);

    for (const file of fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".js") && f !== "index.js")
      .filter((f) => !undeclared.has(f.replace(/\.js$/, "")))) {
      const source = stripComments(fs.readFileSync(path.join(dir, file), "utf8"));
      const match = source.match(GENERATED_FACTORY_PATTERN);
      if (!match) continue; // not this shape — nothing this check can verify
      const missing = destructuredNames(match[1]).filter(
        (name) => !new RegExp(`\\b${name}\\b`).test(barrel)
      );
      if (missing.length) {
        problems.push(`use-cases/${file} destructures ${missing.join(", ")}, which index.js never supplies`);
      }
    }

    return problems.length
      ? { ok: false, detail: `${problems.join("; ")} — ${UPGRADE_OR_INSTRUCTIONS}` }
      : { ok: true };
  }
);

moduleCheck(
  "references.wired",
  "§9",
  "Reference checks and referenced-by guards are wired into use cases",
  (m) => {
    if (!m.spec) return { ok: false, detail: "spec did not load" };
    // use-cases/*.js are authored once (CLAUDE.md's generated/authored
    // split): a module scaffolded before a sibling declared a ref to it, or
    // before 3.3.0 at all, keeps whatever the generator wrote at the time —
    // silently, since nothing about the file looks wrong on its own. The
    // fix is always `kimepop upgrade`'s reference codemods, never a hand
    // edit here, so every miss below names it.
    const { naming, actions, bulk } = m.spec;
    const S = naming.singular;
    const P = naming.plural;
    const missing = [];
    // Files an upgrade cannot fix, reported with the edit to make by hand.
    const handWritten = [];

    if (hasReferenceChecks(m.spec)) {
      const files = [];
      // Gated on the spec's own actions, exactly like the guard files below
      // — a spec without "create"/"update" never gets that use-case file at
      // all (generators/useCases.js), so demanding it here would fail
      // forever on a file the generator must not write.
      if (actions.includes("create")) {
        files.push({ rel: `use-cases/create${S}.js`, call: "resolveReferences" });
      }
      if (actions.includes("update")) {
        files.push({ rel: `use-cases/update${S}.js`, call: "resolveReferences" });
      }
      if (bulk && actions.includes("create")) {
        files.push({ rel: `use-cases/create${P}.js`, call: "resolveReferencesMany" });
      }
      for (const { rel, call } of files) {
        const file = path.join(m.dir, rel);
        if (!fs.existsSync(file)) {
          missing.push(`${rel} (missing)`);
          continue;
        }
        const body = stripComments(fs.readFileSync(file, "utf8"));
        if (!new RegExp(`\\b${call}\\(`).test(body)) missing.push(rel);
      }

      // A record action's own use case (actions/<name>/<key>.js) carries the
      // same resolveReferences wiring as create/update when the module has
      // any checked ref (generators/actionFiles.js's generateRecordUseCase)
      // — unlike create/update/archive/delete it has no barrel coupling (its
      // deps come from the always-regenerated _generated/actions.js), so it
      // is checked here on its own rather than folded into the files list
      // above. Collection and query actions never get this wiring (design
      // §2 — they don't touch a single record's fields), so only "record"
      // actions are checked.
      for (const action of m.spec.customActions || []) {
        if (action.target !== "record") continue;
        const rel = `actions/${action.name}/${action.key}.js`;
        const file = path.join(m.dir, rel);
        if (!fs.existsSync(file)) {
          // A file that is not there comes back from `generate`, which
          // `upgrade` runs: the advice below fits it.
          missing.push(`${rel} (missing)`);
          continue;
        }
        const body = stripComments(fs.readFileSync(file, "utf8"));
        // An edited action use case is on its own: `generate` re-renders it
        // only while untouched, and no upgrade codemod rewrites one, so
        // "run kimepop upgrade" would be advice that cannot work. The fix is
        // printed instead.
        if (!/\bresolveReferences\(/.test(body)) handWritten.push(rel);
      }
    }

    if (hasReferenceGuards(m.spec)) {
      const files = [];
      if (actions.includes("archive")) files.push(`use-cases/archive${S}.js`);
      if (actions.includes("delete")) files.push(`use-cases/delete${S}.js`);
      for (const rel of files) {
        const file = path.join(m.dir, rel);
        if (!fs.existsSync(file)) {
          missing.push(`${rel} (missing)`);
          continue;
        }
        const body = stripComments(fs.readFileSync(file, "utf8"));
        if (!/\bassertNotReferenced\(/.test(body)) missing.push(rel);
      }
    }

    const details = [];
    if (missing.length) details.push(`not wired: ${missing.join(", ")} — ${UPGRADE_OR_INSTRUCTIONS}`);
    if (handWritten.length) {
      const refFields = (m.spec.refFields || [])
        .filter((ref) => ref.check)
        .map((ref) => JSON.stringify(ref.name))
        .join(", ");
      details.push(
        `not wired: ${handWritten.join(", ")} — this file was edited, so neither \`kimepop generate\` nor ` +
          "`kimepop upgrade` rewrites it. Add resolveReferences to the factory's dependencies, declare " +
          `\`const REF_FIELDS = [${refFields}];\` beside RESERVED_CHANGES, and after \`const changes = ...\` add: ` +
          "`if (Object.keys(changes).some((key) => REF_FIELDS.includes(key))) { Object.assign(changes, " +
          "await resolveReferences({ next: { ...previous, ...changes }, previous, session })); }` " +
          "(or delete the file and run `kimepop generate` to have it written again)"
      );
    }

    return details.length ? { ok: false, detail: details.join("; ") } : { ok: true };
  }
);

moduleCheck("references.partialWrites", "§9", "Entity writes preserve concurrent copy sync", (m) => {
  if (!m.spec || !hasCopySync(m.spec)) return { ok: true };
  const partialWrites = require("../utils/codemods/useCasesPartialWrites");
  const targets = partialWrites.targets({ modules: [{ spec: m.spec, naming: m.spec.naming, dir: m.dir }] });
  const missing = targets.filter(({ file }) => {
    const source = stripComments(fs.readFileSync(file, "utf8"));
    const calls = source.match(/\w+Repository\.(?:updateById|archiveById|restoreById)\([\s\S]*?\);/g) || [];
    return calls.some((call) => {
      // A hand-written partial patch does not carry an old entity snapshot.
      if (!/\.toObject\(\)/.test(call)) return false;
      if (!/[,{]\s*previous\s*(?::\s*previous\s*)?[,}]/.test(call)) return true;
      return /\.updateById\(/.test(call) && /\bresolveReferences\(/.test(source) &&
        !/\bchangedFields\s*:/.test(call);
    });
  });
  return missing.length ? {
    ok: false,
    detail: `${missing.map(({ file }) => path.relative(m.dir, file)).join(", ")} can overwrite copied labels — run \`kimepop upgrade\``,
  } : { ok: true };
});

moduleCheck("handlers.sync", "§12", "Handlers pass sync for copy-sync refs", (m) => {
  if (!m.spec) return { ok: false, detail: "spec did not load" };
  // Only a module that itself holds a mode: "sync" ref needs the handler
  // dispatcher wired to copySync.js (design §2) — a module with none has
  // nothing to rewrite when its target changes.
  if (!hasCopySync(m.spec)) return { ok: true };

  const handlerDir = path.join(m.dir, "handlers");
  if (!fs.existsSync(handlerDir)) return { ok: false, detail: "no handlers/" };
  // Textual, like `audit`'s middleware-array check above: looks for the key
  // `sync:` anywhere in the file rather than parsing the buildMakeHandlers(...)
  // call, so it would also accept an unrelated `sync:` property a developer
  // happened to add elsewhere in the same file. That false-positive risk is
  // accepted the same way it is for `audit` — a module small enough to hand-
  // author its own handlers is small enough to notice the coincidence, and
  // the alternative (a real parse) is more machinery than this check needs.
  const wired = fs
    .readdirSync(handlerDir)
    .filter((f) => f.endsWith(".js"))
    .some((f) => /\bsync\s*:/.test(stripComments(fs.readFileSync(path.join(handlerDir, f), "utf8"))));

  return wired
    ? { ok: true }
    : {
        ok: false,
        detail: "handlers do not pass sync to buildMakeHandlers — run `kimepop upgrade`",
      };
});

/**
 * camelSingular → module path for every module in the project, built once
 * per project rather than once per module: `collectModuleSpecs` memoises on
 * the project object, so eighteen modules each resolving their own project
 * meant eighteen misses and 324 spec compiles.
 *
 * IAM preset modules (users/roles/sessions) are included — the decision
 * actually made below. A business module's own field IS meant to be flagged
 * against a preset: `visit.userId` reporting `could be ref(users): userId`
 * is exactly the useful case, info-level and never part of the exit code, no
 * different from flagging it against any other module. What never happens is
 * a *preset* module's own field being reported: every preset field that
 * could collide is already server-owned (sessions.userId is internal) or
 * plural (users.roles), so none of them reach the candidate list to be
 * considered at all — not because IAM modules are special-cased out, but
 * because nothing in them is ever a "plain, public, declared string" to
 * begin with.
 */
const siblingIndexes = new WeakMap();
function siblingNames(m) {
  const project = m.project || resolveProject(m.dir);
  let byName = siblingIndexes.get(project);
  if (!byName) {
    byName = new Map();
    for (const spec of collectModuleSpecs(project, { resolveRefs: false })) {
      byName.set(spec.naming.camelSingular, spec.modulePath);
    }
    siblingIndexes.set(project, byName);
  }
  return byName;
}

moduleCheck("references.sync", "§2", "Every mode: sync ref has a target that can notify it", (m) => {
  if (!m.spec) return { ok: false, detail: "spec did not load" };
  if (!hasCopySync(m.spec)) return { ok: true };

  // A copy follows its target through the target's UPDATED, STATUS_CHANGED
  // and custom-action events. A target that publishes none of them — no
  // `update`, no `changeStatus`, no custom action — leaves `copySync.js`
  // subscribing to nothing, so the ref silently behaves as
  // `mode: "snapshot"`: the copy is written when the reference is set and
  // never refreshed again. Everything else about the module is correct, and
  // the spec may be fixed from either end (give the target an `update`, or
  // drop `mode`), so this is a warning rather than a load-time refusal — a
  // project would otherwise stop generating over a degradation that is
  // safe.
  const degraded = m.spec.refFields
    .filter((ref) => ref.mode === "sync")
    .filter((ref) => !targetPublishesSyncEvent((m.spec.refTargets || {})[ref.target]))
    .map((ref) => `${ref.name} → ${ref.target}`);

  return degraded.length
    ? {
        ok: false,
        level: "warn",
        detail:
          `${degraded.join(", ")} — the target publishes no update, status change or custom ` +
          "action, so nothing refreshes the copies: they behave as mode: \"snapshot\"",
      }
    : { ok: true };
});

moduleCheck(
  "references.candidates",
  "§1",
  "Plain string fields that look like another module's reference",
  (m) => {
    if (!m.spec) return { ok: true };
    // Only a plain, public, declared string can be mistaken for a
    // hand-copied foreign id — a ref field is already a ref, an internal
    // field is server-owned, and a copy field (copyOf set) is itself
    // already the output of a ref's `copy`.
    const candidates = (m.spec.fields || []).filter(
      (f) => f.type === "string" && !f.internal && !f.copyOf
    );
    if (!candidates.length) return { ok: true };

    let byName;
    try {
      byName = siblingNames(m);
    } catch {
      return { ok: true };
    }

    const hits = new Map(); // modulePath -> field names
    for (const field of candidates) {
      if (byName.get(field.name) === m.spec.modulePath) continue; // its own name
      const bareMatch = byName.has(field.name) ? field.name : null;
      const idMatch =
        !bareMatch && field.name.endsWith("Id") && byName.has(field.name.slice(0, -2))
          ? field.name.slice(0, -2)
          : null;
      const name = bareMatch || idMatch;
      if (!name) continue;
      const modulePath = byName.get(name);
      if (modulePath === m.spec.modulePath) continue; // the module's own name
      if (!hits.has(modulePath)) hits.set(modulePath, []);
      hits.get(modulePath).push(field.name);
    }
    if (!hits.size) return { ok: true };

    const detail = [...hits.entries()]
      .map(([modulePath, fields]) => `could be ref(${modulePath}): ${fields.join(", ")}`)
      .join("; ");
    return { ok: false, level: "info", detail };
  }
);

moduleCheck(
  "inputOnly.stripped",
  "§13",
  "Every inputOnly field is stripped before the entity is built",
  (m) => {
    if (!m.spec) return { ok: false, detail: "spec did not load" };
    if (!m.spec.actions.includes("create")) return { ok: true };

    const inputOnlyNames = m.spec.inputOnlyFields.map((f) => f.name);
    if (!inputOnlyNames.length) return { ok: true };

    // use-cases/create<S>.js is authored once from generators/useCases.js's
    // output (CLAUDE.md's generated/authored split) and never rewritten.
    // Adding an inputOnly field to the spec after that file already exists
    // leaves it spreading `...data` straight into make<S>() — silently,
    // because the entity's toObject() return value still looks correct to
    // anything reading it, and a default mongoose (strict: true) write
    // drops the unknown path without complaint. For a password specifically
    // this means passwordHash is never set and the account can never
    // authenticate, with nothing in the response or logs to explain why.
    const S = m.spec.naming.singular;
    const file = path.join(m.dir, "use-cases", `create${S}.js`);
    if (!fs.existsSync(file)) {
      return { ok: false, detail: `no use-cases/create${S}.js to check` };
    }

    const body = fs.readFileSync(file, "utf8");
    // A field the generator stripped is either destructured directly off
    // `data` (the generated pattern: `const { name, ...rest } = data;`) or
    // read off it explicitly (`data.name`) by a developer who rewrote the
    // strip by hand. If the field's name appears in neither form, nothing
    // in this file ever separates it from `data` before make<S>() is
    // called.
    const unstripped = inputOnlyNames.filter((name) => {
      const destructured = new RegExp(
        `\\{[^{}]*\\b${name}\\b[^{}]*\\}\\s*=\\s*data\\b`
      );
      const propertyAccess = new RegExp(`\\bdata\\.${name}\\b`);
      return !destructured.test(body) && !propertyAccess.test(body);
    });

    return unstripped.length
      ? {
          ok: false,
          detail: `use-cases/create${S}.js does not strip inputOnly field(s): ${unstripped.join(
            ", "
          )} — it was added to the spec after this authored file was written`,
        }
      : { ok: true };
  }
);

moduleCheck("swagger", "§22.1", "Every route is documented", (m) => {
  if (!m.spec) return { ok: false, detail: "spec did not load" };
  const file = path.join(
    m.dir,
    "_generated",
    `${m.spec.naming.camelSingular}.swagger.js`
  );
  if (!fs.existsSync(file)) return { ok: false, detail: "no OpenAPI file" };

  const body = fs.readFileSync(file, "utf8");
  const base = `/api/v1/${m.spec.routePath}`;
  const expected = [];
  const a = m.spec.actions;
  if (a.includes("list") || a.includes("create")) expected.push(`${base}:`);
  if (a.includes("find") || a.includes("update") || a.includes("delete")) {
    expected.push(`${base}/{${m.spec.naming.idField}}:`);
  }
  if (a.includes("archive")) {
    expected.push(`${base}/{${m.spec.naming.idField}}/archive:`);
  }
  if (a.includes("restore")) {
    expected.push(`${base}/{${m.spec.naming.idField}}/restore:`);
  }
  if (a.includes("changeStatus")) {
    expected.push(`${base}/{${m.spec.naming.idField}}/status:`);
  }
  if (m.spec.bulk) {
    if (a.some((x) => ["create", "update", "delete"].includes(x))) {
      expected.push(`${base}/bulk:`);
    }
    if (a.includes("archive")) expected.push(`${base}/bulk/archive:`);
    if (a.includes("restore")) expected.push(`${base}/bulk/restore:`);
  }
  // The built-in lookup (design §2) is a route like any other, read from
  // utils/customActions.js#lookupAction exactly as the registry, the OpenAPI
  // generator and the derived routes test read it.
  const lookup = lookupAction(m.spec);
  if (lookup) expected.push(`${base}/lookup:`);

  for (const action of m.spec.customActions || []) {
    expected.push(`${base}${actionRoutePath(action, `{${m.spec.naming.idField}}`)}:`);
  }

  const missing = expected.filter((p) => !body.includes(p));
  return missing.length
    ? { ok: false, detail: `undocumented: ${missing.join(", ")}` }
    : { ok: true, detail: `${expected.length} paths documented` };
});

moduleCheck("tests", "§21.1", "Has derived and authored tests", (m) => {
  const generatedDir = path.join(m.dir, "tests", "_generated");
  if (!fs.existsSync(generatedDir)) {
    return { ok: false, detail: "no tests/_generated — run kimepop generate" };
  }
  const derived = fs.readdirSync(generatedDir).filter((f) => f.endsWith(".test.js"));
  const authored = fs
    .readdirSync(path.join(m.dir, "tests"))
    .filter((f) => f.endsWith(".test.js"));

  if (!derived.length) return { ok: false, detail: "no derived test files" };
  return authored.length
    ? { ok: true, detail: `${derived.length} derived, ${authored.length} authored` }
    : {
        ok: false,
        level: "warn",
        detail: "no authored test file for business rules",
      };
});

moduleCheck("readme", "§22", "Has a README", (m) =>
  fs.existsSync(path.join(m.dir, "README.md"))
    ? { ok: true }
    : { ok: false, detail: "no README.md" }
);

/*
 * Unfinished authored work. These never fail on their own — a freshly
 * scaffolded module is expected to carry them — but `--strict` turns them
 * into failures so CI can refuse a module nobody has filled in.
 */

moduleCheck("stub.validate", "§6.3", "Entity carries business rules", (m) => {
  if (!m.spec) return { ok: true };
  const file = path.join(m.dir, "entities", `${m.spec.naming.camelSingular}.js`);
  if (!fs.existsSync(file)) return { ok: true };
  const stub = new RegExp(
    `validate\\s*\\(\\s*props\\s*\\)\\s*\\{\\s*// Add ${m.spec.naming.singular} business rules here\\.\\s*\\}`
  );
  return stub.test(fs.readFileSync(file, "utf8"))
    ? {
        ok: false,
        level: "stub",
        detail: `validate hook still the stub — entities/${m.spec.naming.camelSingular}.js`,
      }
    : { ok: true };
});

// Strict preflight checks direct Jest calls, including literal bracket access.
// Do not evaluate project code here. Aliases, generated calls and dynamic
// property expressions are left to the runner's actual TODO count.
function hasTestTodo(body) {
  const literals = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/g;
  const code = body.replace(literals, (token) => {
    if (token.startsWith("/")) return " ";
    return token.slice(1, -1) === "todo" ? '"todo"' : '""';
  });
  return /(?<![\w$.])(?:it|test)\s*(?:\.\s*todo|\[\s*"todo"\s*\])\s*\(/.test(code);
}

moduleCheck("stub.tests", "§21", "Authored tests test something", (m) => {
  const dir = path.join(m.dir, "tests");
  if (!fs.existsSync(dir)) return { ok: true }; // `tests` reports it
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".test.js"));
  if (!files.length) return { ok: true }; // `tests` warns about it
  let real = false;
  let unfinished;
  for (const f of files) {
    const body = fs.readFileSync(path.join(dir, f), "utf8");
    real ||= [...body.matchAll(/\b(?:it|test)((?:\.\w+)*)\s*\(/g)].some(
      ([, modifiers]) => !modifiers.includes(".todo")
    );
    if (m.strict && hasTestTodo(body)) unfinished = f;
    if (real && (!m.strict || unfinished)) break;
  }
  if (!real) return { ok: false, level: "stub", detail: "tests are only it.todo — tests/*.test.js" };
  return unfinished
    ? { ok: false, level: "stub", detail: `unfinished test in tests/${unfinished}` }
    : { ok: true };
});

moduleCheck("stub.policy", "§15.3", "Policy carries an access rule", (m) => {
  const dir = path.join(m.dir, "policies");
  if (!fs.existsSync(dir)) return { ok: true };
  const stubbed = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".policy.js"))
    .filter((f) => fs.readFileSync(path.join(dir, f), "utf8").includes("kimepop:policy-stub"));
  return stubbed.length
    ? {
        ok: false,
        level: "stub",
        detail: `policy still the stub — ${stubbed.map((f) => `policies/${f}`).join(", ")}`,
      }
    : { ok: true };
});

moduleCheck("stub.actionHook", "§9", "Custom action hooks carry business logic", (m) => {
  if (!m.spec) return { ok: true };
  // A record action whose spec already says what to write (set entries, or
  // exactly one target status) works with the stub hook untouched. Anything
  // else — a record action that has to choose, or any collection or query
  // action — does nothing useful until the hook is written.
  const needsHook = (a) =>
    a.target !== "record" || !(a.set.length || (a.to && a.to.length === 1));
  const stubbed = (m.spec.customActions || [])
    .filter(needsHook)
    .map((a) => `actions/${a.name}/${a.name}.hook.js`)
    .filter((rel) => {
      const file = path.join(m.dir, rel);
      return fs.existsSync(file) && fs.readFileSync(file, "utf8").includes("kimepop:action-hook-stub");
    });
  return stubbed.length
    ? { ok: false, level: "stub", detail: `action hook still the stub — ${stubbed.join(", ")}` }
    : { ok: true };
});

moduleCheck("stub.readme", "§22", "README is filled in", (m) => {
  const file = path.join(m.dir, "README.md");
  if (!fs.existsSync(file)) return { ok: true }; // `readme` reports it
  return fs
    .readFileSync(file, "utf8")
    .includes("_Document the business problem this module solves")
    ? { ok: false, level: "stub", detail: "README placeholder sections unfilled" }
    : { ok: true };
});

/**
 * Top-level keys of the object passed to Object.freeze in a controllers
 * barrel, or null when the file has no such object. Tracks bracket depth
 * line by line so a nested `validate: ...` inside a factory call is not
 * mistaken for a controller key. Not a JavaScript parser.
 */
function frozenObjectKeys(source) {
  const body = stripComments(source);
  const start = body.search(/Object\.freeze\(\s*\{/);
  if (start === -1) return null;
  const keys = [];
  let depth = 0;
  for (const line of body.slice(body.indexOf("{", start) + 1).split("\n")) {
    if (depth === 0) {
      const match = line.match(/^\s*(\w+)\s*(?::|,\s*$)/);
      if (match) keys.push(match[1]);
    }
    for (const ch of line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "")) {
      if ("({[".includes(ch)) depth += 1;
      else if (")}]".includes(ch)) depth -= 1;
      if (depth < 0) return keys;
    }
  }
  return null; // never closed
}

moduleCheck("actions.handRouted", "§11", "Controllers are standard or declared actions", (m) => {
  if (!m.spec) return { ok: true };
  const file = path.join(m.dir, "controllers", "index.js");
  if (!fs.existsSync(file)) return { ok: true };
  const keys = frozenObjectKeys(fs.readFileSync(file, "utf8"));
  if (!keys) return { ok: true };
  const known = new Set([
    ...standardKeys(m.spec.naming),
    ...(m.spec.customActions || []).map((a) => a.key),
  ]);
  const handRouted = keys.filter((k) => !known.has(k));
  return handRouted.length
    ? {
        ok: false,
        level: "info",
        detail: `hand-routed: ${handRouted.join(", ")} — see docs/UPGRADING.md (3.2.0) to declare them in customActions`,
      }
    : { ok: true };
});

moduleCheck("no.console", "§19.1", "No console.* in module code", (m) => {
  const offenders = findConsoleOffenders(m.dir);
  return offenders.length
    ? { ok: false, level: "warn", detail: offenders.join(", ") }
    : { ok: true };
});

/* ---------- runner ---------- */

module.exports = async function doctor(options = {}) {
  const project = resolveProject();

  // Walks modules and, per §4.2, the sub-modules nested inside them.
  const collect = (dir, prefix = "") => {
    const found = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const childDir = path.join(dir, entry.name);
      const specPath = findSpecFile(childDir);
      if (!specPath) continue;

      let spec = null;
      let specError = null;
      try {
        // The same loader the generator uses (core paths, parent spec,
        // route path) — otherwise every nested module would be reported as
        // stale or documented at the wrong URL.
        spec = loadModuleSpec(project, childDir);
      } catch (error) {
        specError = error.message;
      }

      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      // The one project object, carried on every module: utils/project.js
      // memoises discovery and normalised specs on it (a WeakMap keyed by
      // identity), so a per-module check that asks about the project's other
      // modules must ask through this object rather than resolve a fresh one
      // and re-compile every spec in the project, once per module.
      found.push({ name, dir: childDir, specPath, spec, specError, project, strict: options.strict });
      found.push(...collect(childDir, name));
    }
    return found;
  };

  const modules = collect(project.modulesDir);

  const ctx = { project, modules };
  let failures = 0;
  let warnings = 0;
  let unfinished = 0;
  let infos = 0;

  const emit = (result, { section, description }) => {
    const level = result.ok
      ? "pass"
      : result.level === "warn" || result.level === "stub" || result.level === "info"
        ? result.level
        : "fail";
    if (level === "fail") failures += 1;
    if (level === "warn") warnings += 1;
    if (level === "stub") unfinished += 1;
    // Informational only: never a failure, warning or unfinished item, and
    // never part of the exit code.
    if (level === "info") infos += 1;

    const mark = {
      pass: green("PASS"),
      warn: yellow("WARN"),
      stub: yellow("TODO"),
      info: dim("INFO"),
      fail: red("FAIL"),
    }[level];
    const detail = result.detail ? dim(` — ${result.detail}`) : "";
    console.log(`  ${mark}  ${dim(section.padEnd(6))} ${description}${detail}`);
  };

  // A check's `run` throwing must never take down the rest of the report —
  // a doctor check exists to name what's wrong with one file, not to make
  // every other check unreachable because that one file is malformed. Used
  // for both the project-level and per-module loops below so a check
  // written for one context is exception-safe in the other too, rather than
  // each loop separately deciding whether to guard itself.
  const runSafely = (c, arg) => {
    try {
      emit(c.run(arg), c);
    } catch (error) {
      failures += 1;
      console.log(`  ${red("FAIL")}  ${dim(c.section.padEnd(6))} ${c.description} ${dim(`— ${error.message}`)}`);
    }
  };

  console.log(`\n${bold("kimepop doctor")} ${dim(project.root)}\n`);
  console.log(bold("Project"));
  for (const c of CHECKS) runSafely(c, ctx);

  for (const module of modules) {
    console.log(`\n${bold(`Module: ${module.name}`)}`);
    if (module.specError) {
      failures += 1;
      // A sub-module spec written before 3.1.0 has no parent field; the
      // loader rejects it, and `kimepop upgrade` is what adds one.
      const hint = /must declare one field with parent: true/.test(module.specError)
        ? " — run `kimepop upgrade` (or add the parent field by hand if upgrade listed it as a manual edit)"
        : "";
      console.log(`  ${red("FAIL")}  ${dim("§25   ")} Spec is invalid ${dim(`— ${module.specError}${hint}`)}`);
      continue;
    }
    for (const c of MODULE_CHECKS) runSafely(c, module);
  }

  const total = CHECKS.length + MODULE_CHECKS.length * modules.length;
  // Under --strict, unfinished work fails the run on its own — the summary
  // must not say "all checks passed" in that case, and the reason for the
  // non-zero exit code must be stated explicitly rather than left for the
  // reader to infer from the "N unfinished" suffix (the thrown error itself
  // is `.silent`, so this line is the only place that reason is ever shown).
  const strictFailure = Boolean(options.strict) && unfinished > 0;
  console.log(
    `\n${
      failures
        ? red(`${failures} failed`)
        : strictFailure
          ? red("failing under --strict")
          : green("all checks passed")
    }` +
      `${warnings ? yellow(`, ${warnings} warning${warnings === 1 ? "" : "s"}`) : ""}` +
      `${unfinished ? yellow(`, ${unfinished} unfinished`) : ""}` +
      `${infos ? dim(`, ${infos} info`) : ""}` +
      dim(`  (${total} checks)\n`)
  );
  if (strictFailure) {
    console.log(
      red(`--strict: ${unfinished} unfinished item(s) count as failures`)
    );
  }

  // Commander turns `--no-exit-code` into `{ exitCode: false }`;
  // `noExitCode` is kept for programmatic callers.
  const suppressExit = options.exitCode === false || options.noExitCode === true;
  const failing = failures > 0 || strictFailure;
  if (failing && !suppressExit) {
    const error = new Error(
      failures
        ? `${failures} check(s) failed`
        : `${unfinished} unfinished item(s) under --strict`
    );
    error.silent = true;
    throw error;
  }
};
