const path = require("path");
const fs = require("fs");
const { modulePathFromDir, buildReverseIndex } = require("./references");

/** Thrown for anything the user can fix; the CLI prints it without a stack. */
class UserError extends Error {}

const MODULE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*$/;

/**
 * Module names become directory names, route segments and identifiers, so
 * they are validated before anything touches the filesystem. This also
 * closes the path-traversal hole a raw `path.join` would leave open.
 */
function assertSafeName(name, label = "Module name") {
  if (!name || !MODULE_NAME_PATTERN.test(name)) {
    throw new UserError(
      `${label} "${name}" is invalid. Use letters and digits only, starting with a letter (e.g. assetMaintenance).`
    );
  }
  return name;
}

/** Walks up from cwd looking for a kimepop project. */
function resolveProject(startDir = process.cwd()) {
  let dir = path.resolve(startDir);

  while (true) {
    const modulesDir = path.join(dir, "src", "modules");
    const coreDir = path.join(dir, "src", "core");
    if (fs.existsSync(modulesDir) && fs.existsSync(coreDir)) {
      return { root: dir, srcDir: path.join(dir, "src"), modulesDir, coreDir };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  throw new UserError(
    "Not inside a kimepop project — no src/modules and src/core found in this directory or any parent.\n" +
      "Run `kimepop create-project <name>` first, or cd into an existing project."
  );
}

function resolveModule(moduleName, project = resolveProject()) {
  // Accepts "asset" and the nested "asset/disposal" form, validating each
  // segment so no segment can be "..".
  const segments = String(moduleName).split("/").filter(Boolean);
  if (!segments.length) assertSafeName(moduleName);
  segments.forEach((segment) => assertSafeName(segment));

  const moduleDir = path.join(project.modulesDir, ...segments);

  // Belt and braces: the name pattern already forbids traversal, but the
  // resolved path is checked against the modules directory regardless.
  if (!path.resolve(moduleDir).startsWith(path.resolve(project.modulesDir))) {
    throw new UserError(`Refusing to write outside src/modules.`);
  }
  return { ...project, moduleName, moduleDir };
}

/** Finds `<module>/<camel>.spec.js` without knowing the entity's casing. */
function findSpecFile(moduleDir) {
  if (!fs.existsSync(moduleDir)) return null;
  const match = fs
    .readdirSync(moduleDir)
    .find((f) => f.endsWith(".spec.js"));
  return match ? path.join(moduleDir, match) : null;
}

function loadSpec(specPath) {
  delete require.cache[require.resolve(specPath)];
  return require(specPath);
}

/**
 * Walks a module tree collecting every "<name>[/<sub>...]" path that has a
 * spec file. `kimepop generate` (deciding what to regenerate) and the
 * permission registry (deciding what to fold in) both need this same
 * answer, so it lives in one place rather than being re-derived by each
 * caller — the duplicated-derivation mistake CLAUDE.md calls out.
 *
 * `onDirectory(dir)` is called for every child directory the walk lists,
 * before it is looked into, whether or not it turns out to hold a spec —
 * the module-list memo stamps each one (see discoverModulesCached).
 */
function discoverSpecModules(dir, prefix = "", onDirectory = null) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const childDir = path.join(dir, entry.name);
    if (onDirectory) onDirectory(childDir);
    if (!findSpecFile(childDir)) continue;
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    found.push(name, ...discoverSpecModules(childDir, name, onDirectory));
  }
  return found;
}

/**
 * Resolves an in-memory raw spec for the module at `moduleDir`: normalises
 * it, attaches the core-relative require paths for its nesting depth, and —
 * for a sub-module — its parent's resolved spec and the parent-prefixed
 * `routePath` ("projects/milestones").
 *
 * This is the one place a module's position in the tree is turned into
 * facts about it. `applySpec` (every add/generate command), `kimepop doctor`
 * and collectModuleSpecs all go through here, so the generator and doctor
 * cannot disagree about where a module is mounted or what its parent is.
 * It never touches the filesystem except to read parent specs, so a spec
 * that cannot be resolved is refused before anything is written.
 */
function resolveSpec({
  moduleDir,
  rawSpec,
  project,
  resolveUses = true,
  resolveRefs = true,
  normalized = null,
}) {
  // Required lazily: utils/spec.js and utils/modulePaths.js do not require
  // this file today, but keeping these next to their use is one less cycle
  // to reason about if that ever changes.
  const { normalizeSpec, SpecError } = require("./spec");
  const { withPaths, depthOf, routePathFor } = require("./modulePaths");

  const resolvedProject = project || resolveProject(moduleDir);
  const depth = depthOf(moduleDir, resolvedProject.modulesDir);
  const modulePath = modulePathFromDir(moduleDir, resolvedProject.modulesDir);
  // `normalized` is loadModuleSpec handing over the cached normalisation of
  // this same raw spec (see readNormalizedSpec).
  let spec = normalized || normalizeSpec(rawSpec, { modulePath });

  if (spec.storage) {
    const pkg = JSON.parse(fs.readFileSync(path.join(resolvedProject.root, "package.json"), "utf8"));
    if (!["sqlite", "postgres"].includes(pkg.kimepop?.database))
      throw new SpecError("Relational storage requires SQLite or PostgreSQL.");
    if (!fs.existsSync(path.join(resolvedProject.root, "src/core/db/relational.js")))
      throw new SpecError("Run kimepop upgrade before enabling relational storage.");
  }

  let parentSpec = null;
  if (depth > 0) {
    parentSpec = loadModuleSpec(resolvedProject, path.dirname(moduleDir), {
      resolveUses: false,
      resolveRefs: false,
    });
    if (parentSpec.recordScope || parentSpec.contextPolicy)
      throw new SpecError("Use a checked reference instead of a nested route under a scoped parent.");
    if (!spec.parentField) {
      const parent = parentSpec.naming.camelSingular;
      throw new SpecError(
        `${spec.naming.camelSingular}.spec.js is a sub-module of ${parent} and must declare one field with parent: true (e.g. ${parent}: { type: "string", required: true, parent: true }).`
      );
    }
  } else if ((spec.recordScope || spec.contextPolicy) && fs.existsSync(moduleDir) && discoverSpecModules(moduleDir).length) {
    throw new SpecError("Move nested routes to checked references before enabling record access.");
  } else if (spec.parentField) {
    throw new SpecError("parent: true is only valid in a sub-module spec.");
  }

  // Custom actions' `uses` (design §2): each named module must exist and
  // have a spec. Used modules are resolved without their own `uses`, so two
  // modules that use each other do not recurse.
  const usesSpecs = {};
  if (resolveUses) {
    for (const action of spec.customActions || []) {
      for (const used of action.uses) {
        if (usesSpecs[used]) continue;
        const usedDir = path.join(resolvedProject.modulesDir, ...used.split("/"));
        if (!findSpecFile(usedDir)) {
          throw new SpecError(
            `customActions "${action.name}" uses "${used}", which has no module spec.`
          );
        }
        const usedSpec = loadModuleSpec(resolvedProject, usedDir, {
          resolveUses: false,
          resolveRefs: false,
        });
        usesSpecs[used] = Object.freeze({ naming: usedSpec.naming, dir: used });
      }
    }
    // Each used module injects <name>Repository/Services/Actions, named after
    // its entity; two used modules with the same entity name would silently
    // shadow one another in the registry.
    const byName = new Map();
    for (const [used, { naming }] of Object.entries(usesSpecs)) {
      const name = naming.camelSingular;
      if (byName.has(name)) {
        throw new SpecError(
          `customActions uses "${byName.get(name)}" and "${used}", which both inject ${name}Repository, ${name}Services and ${name}Actions.`
        );
      }
      byName.set(name, used);
    }
  }

  let refTargets = Object.freeze({});
  let referencedBy = Object.freeze([]);
  if (resolveRefs) {
    refTargets = resolveRefTargets(spec, resolvedProject, modulePath);
    // Only copy fields depend on the targets (they take the source's type).
    if (spec.refFields.some((ref) => ref.copy)) {
      spec = normalizeSpec(rawSpec, { modulePath, refTargets });
    }
    assertRefsAgainstTargets(spec, refTargets);
    if (spec.relations) {
      if (!fs.existsSync(path.join(resolvedProject.root, "src/core/db/expand.js")))
        throw new SpecError("Run kimepop upgrade before declaring relational expansions.");
      require("./relational").resolveRelations(spec, modulePath, name =>
        loadModuleSpec(resolvedProject, path.join(resolvedProject.modulesDir, name),
          { resolveUses: false, resolveRefs: false }), SpecError);
    }
    if (spec.storage && spec.refFields.some(f => f.check && f.onDelete !== "allow" && !refTargets[f.target]?.storage))
      throw new SpecError("A checked relational reference requires a relational target.");
    referencedBy = referencedByOf({ ...spec, modulePath }, resolvedProject);
  }

  const routePath = routePathFor(spec, parentSpec);
  return Object.freeze({
    ...withPaths(spec, depth),
    modulePath,
    parentSpec,
    routePath,
    usesSpecs: Object.freeze(usesSpecs),
    refTargets,
    referencedBy,
  });
}

/**
 * Per-project memo for resolving references (one command's worth of work).
 * Resolving a module scans every spec in the project for the referenced-by
 * index, so without it a command touching N modules normalises N² specs.
 *
 * Keyed on the project object, and never trusted blindly: a command writes
 * specs and module folders between resolutions (add-sub-module resolves the
 * parent, writes the sub-module, then rebuilds the permission registry), so
 * a normalised spec is reused only while its file keeps its size, inode and
 * modification times, and the discovered module list only while src/modules
 * and every directory the walk listed — module or not, so a spec written
 * into an existing spec-less folder is noticed — keep their modification
 * times. (Stats rather than reads: reading every spec file on every
 * resolution cost more than the normalising it saved.)
 *
 * The stamps are a safety net, not the contract. Code that writes or
 * rewrites spec files (add-module, add-sub-module, upgrade's codemods) must
 * then either use a fresh project object or call forgetProjectCache(project)
 * before resolving again — a filesystem with coarse timestamps can hide a
 * same-size rewrite within one tick.
 *
 * Cached normalised specs are shared by every resolution that reads them, so
 * their `fields` and `refFields` entries are deep-frozen.
 */
const projectCaches = new WeakMap();

/** Drops everything memoised for `project`; call after writing spec files. */
function forgetProjectCache(project) {
  projectCaches.delete(project);
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function cacheFor(project) {
  let cache = projectCaches.get(project);
  if (!cache) {
    cache = { discovery: null, specs: new Map() };
    projectCaches.set(project, cache);
  }
  return cache;
}

const fileStampOf = (file) => {
  try {
    const { size, ino, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
    return `${size}:${ino}:${mtimeNs}:${ctimeNs}`;
  } catch {
    return null;
  }
};

const mtimeOf = (dir) => {
  try {
    return fs.statSync(dir, { bigint: true }).mtimeNs;
  } catch {
    return null;
  }
};

/** discoverSpecModules, memoised: `[{ modulePath, moduleDir, specPath }]`. */
function discoverModulesCached(project) {
  const cache = cacheFor(project);
  const current = cache.discovery;
  if (current && [...current.stamps].every(([dir, stamp]) => mtimeOf(dir) === stamp)) {
    return current.modules;
  }
  const stamps = new Map([[project.modulesDir, mtimeOf(project.modulesDir)]]);
  const listed = (dir) => stamps.set(dir, mtimeOf(dir));
  const modules = discoverSpecModules(project.modulesDir, "", listed).map((modulePath) => {
    const moduleDir = path.join(project.modulesDir, ...modulePath.split("/"));
    return { modulePath, moduleDir, specPath: findSpecFile(moduleDir) };
  });
  cache.discovery = { stamps, modules };
  return modules;
}

/**
 * The raw and normalised (unresolved) spec in `specPath`, memoised on the
 * file's stat stamp. A spec that fails to load or normalise throws the same
 * error each time.
 */
function readNormalizedSpec(project, moduleDir, specPath) {
  const { normalizeSpec } = require("./spec");
  const cache = cacheFor(project);
  const stamp = fileStampOf(specPath);
  let entry = cache.specs.get(specPath);
  if (!entry || entry.stamp !== stamp) {
    const modulePath = modulePathFromDir(moduleDir, project.modulesDir);
    try {
      // A read-only inspection resolves every parent, use and reference
      // against the captured static declarations, including recursive loads.
      const raw = project.readSpec ? project.readSpec(specPath) : loadSpec(specPath);
      const spec = normalizeSpec(raw, { modulePath });
      spec.fields.forEach(deepFreeze);
      spec.refFields.forEach(deepFreeze);
      entry = { stamp, raw, spec };
    } catch (error) {
      entry = { stamp, error };
    }
    cache.specs.set(specPath, entry);
  }
  if (entry.error) throw entry.error;
  return entry;
}

/**
 * Every name a module answers to, lowercased, mapped to its module path: a
 * module is named by its path and by its model name (camelSingular), either
 * of which an objectId `ref` or a ref `to` may use, in any case.
 *
 * The loader below refuses an objectId whose `ref` hits this index, and
 * `kimepop upgrade`'s objectid-to-ref codemod converts exactly those fields,
 * so the two read the project the same way (CLAUDE.md — one derivation, one
 * place).
 */
function moduleNameIndex(project) {
  const moduleByName = new Map();
  for (const { modulePath, moduleDir, specPath } of discoverModulesCached(project)) {
    moduleByName.set(modulePath.toLowerCase(), modulePath);
    try {
      const { naming } = readNormalizedSpec(project, moduleDir, specPath).spec;
      moduleByName.set(naming.camelSingular.toLowerCase(), modulePath);
    } catch {
      // An unloadable spec is reported on its own; its path still counts.
    }
  }
  return moduleByName;
}

// A junction may only use a module in this service. Resolve exact keys even
// on case-insensitive hosts and never follow a linked directory or spec.
function junctionTarget(project, key) {
  const fail = () => { throw new UserError("Expected one local junction target spec for " + key + "."); };
  let dir = project.modulesDir;
  if (fs.realpathSync(dir) !== path.join(fs.realpathSync(project.root), "src", "modules")) fail();
  for (const part of key.split("/")) {
    if (!MODULE_NAME_PATTERN.test(part) || !fs.readdirSync(dir).includes(part)) fail();
    dir = path.join(dir, part);
    if (!fs.lstatSync(dir).isDirectory() || !findSpecFile(dir)) fail();
  }
  const files = fs.readdirSync(dir).filter(file => file.endsWith(".spec.js"));
  const stat = files.length === 1 && fs.lstatSync(path.join(dir, files[0]));
  if (!stat || !stat.isFile() || stat.nlink !== 1) fail();
  return dir;
}

/**
 * Loads every module a spec's ref fields point at (design §1), after
 * refusing an objectId that points at a kimepop module. Targets are
 * normalised but not resolved, so two modules that refer to each other do
 * not recurse.
 */
function resolveRefTargets(spec, project, modulePath) {
  const { SpecError } = require("./spec");

  const collect = fields => fields.flatMap(f => [f, ...collect(f.children || [])]);
  const objectIds = collect(spec.fields).filter(f => f.type === "objectId" && f.ref);
  if (objectIds.length) {
    const moduleByName = moduleNameIndex(project);
    // A declaration being added has no spec file yet. Apply the same
    // local-model restriction before writing it as on regeneration.
    moduleByName.set(modulePath.toLowerCase(), modulePath);
    moduleByName.set(spec.naming.camelSingular.toLowerCase(), modulePath);
    for (const field of objectIds) {
      const module = moduleByName.get(String(field.ref).toLowerCase());
      if (module) {
        throw new SpecError(
          `field "${field.name}": objectId cannot point at the kimepop module "${module}" — use ref(${module}); kimepop ids are strings.`
        );
      }
    }
  }

  const refTargets = {};
  for (const ref of spec.refFields) {
    if (!ref.authorizeLink) continue;
    if (ref.target === modulePath) throw new SpecError("Junction links cannot target their own module.");
    junctionTarget(project, ref.target);
  }
  const polymorphic = spec.fields.flatMap(f => (f.targets || []).map(target => ({ name: f.name, target })));
  for (const ref of [...spec.refFields, ...polymorphic]) {
    const target = ref.target;
    if (refTargets[target]) continue;
    let targetSpec = spec;
    if (target !== modulePath) {
      const targetDir = path.join(project.modulesDir, ...target.split("/"));
      const specPath = findSpecFile(targetDir);
      if (!specPath) {
        throw new SpecError(`field "${ref.name}": to "${target}" has no module spec.`);
      }
      targetSpec = readNormalizedSpec(project, targetDir, specPath).spec;
    }
    if (targetSpec.recordScope || targetSpec.contextPolicy) checkScopedReference(targetSpec, ref);
    refTargets[target] = Object.freeze({
      ...(targetSpec.storage ? { storage: targetSpec.storage } : {}),
      ...(targetSpec.domain === "iam" ? { domain: "iam" } : {}),
      ...(targetSpec.recordScope || targetSpec.contextPolicy ? { recordScope: targetSpec.recordScope || "context" } : {}),
      naming: targetSpec.naming,
      read: targetSpec.permissions.read,
      fields: targetSpec.fields,
      refFields: targetSpec.refFields,
      statuses: targetSpec.statuses,
      // What the target publishes: a `mode: "sync"` ref can only follow a
      // target that publishes an event a copied field could have changed in
      // (generators/references.js#targetPublishesSyncEvent).
      actions: targetSpec.actions,
      customActions: targetSpec.customActions,
      modulePath: target,
    });
  }
  return Object.freeze(refTargets);
}

function checkScopedReference(target, ref) {
  try {
    require("../gui/web/domain.mjs").validateScopedLink(target, ref);
  } catch (error) {
    throw new (require("./spec").SpecError)(ref.name + ": " + error.message);
  }
}

/** The checks on a ref that need its target's spec: copy sources, statuses, within. */
function assertRefsAgainstTargets(spec, refTargets) {
  const { SpecError } = require("./spec");
  const workflow = spec.workflowPolicy && require("../gui/web/domain.mjs");
  const related = workflow?.workflowRelatedFields(spec.workflowPolicy);
  const linkedModels = new Set([spec.naming.camelSingular]);

  for (const ref of spec.refFields) {
    const where = `field "${ref.name}"`;
    const target = refTargets[ref.target];
    if (ref.authorizeLink) {
      if (target.domain === "iam" || !target.actions.includes("find") || !target.read)
        throw new SpecError(where + ": a junction needs a readable business module.");
      if (linkedModels.has(target.naming.camelSingular))
        throw new SpecError(where + ": junction target model names conflict.");
      linkedModels.add(target.naming.camelSingular);
    }
    if (target.recordScope) checkScopedReference(target, ref);
    if (related?.has(ref.name)) {
      try { workflow.validateRelatedTarget(target); }
      catch (error) { throw new SpecError(where + ": " + error.message); }
    }

    for (const { source } of ref.copy || []) {
      const src = target.fields.find((f) => f.name === source);
      if (!src || src.internal || src.inputOnly || src.classification || src.visibleWhen || ["secret", "encrypted"].includes(src.type)) {
        throw new SpecError(`${where}: copy source "${source}" is not a public field of ${ref.target}.`);
      }
    }

    for (const status of ref.refStatus || []) {
      if (!(target.statuses || []).includes(status)) {
        throw new SpecError(`${where}: status "${status}" is not a status of ${ref.target}.`);
      }
    }

    if (ref.within) {
      const partner = spec.refFields.find((r) => r.name === ref.within);
      const match = target.refFields.find((r) => r.name === ref.within);
      if (!match || match.target !== partner.target) {
        throw new SpecError(
          `${where}: within "${ref.within}" requires ${ref.target} to have a ref field "${ref.within}" pointing at ${partner.target}.`
        );
      }
    }
  }
}

// Only the fresh, private service worker has a closed, immutable set of
// declarations. Avoid rebuilding its reverse map for every generated module.
// Existing source projects still use the stat-checked discovery path below.
function indexStagedReferences(project) {
  const specs = discoverModulesCached(project).map(({ modulePath, moduleDir, specPath }) => ({
    ...readNormalizedSpec(project, moduleDir, specPath).spec, modulePath,
  }));
  cacheFor(project).staged = buildReverseIndex(specs);
}

/**
 * The refs across the project that point at this module. The index is built
 * from every spec on disk that normalises — whether or not it would resolve;
 * a module whose `uses` is broken still refers to what it refers to — with
 * this module's on-disk spec replaced by the one being resolved, which may
 * not be written yet. A spec that does not normalise is skipped (doctor
 * reports it on its own).
 */
function referencedByOf(spec, project) {
  const staged = cacheFor(project).staged;
  if (staged) {
    const entries = Object.hasOwn(staged, spec.modulePath) ? staged[spec.modulePath] : [];
    return Object.freeze(entries.map(Object.freeze));
  }
  const specs = [spec];
  for (const { modulePath, moduleDir, specPath } of discoverModulesCached(project)) {
    if (modulePath === spec.modulePath) continue;
    try {
      specs.push({ ...readNormalizedSpec(project, moduleDir, specPath).spec, modulePath });
    } catch {
      // Does not normalise — not part of the index until it is fixed.
    }
  }
  // A targeted regeneration of the newly private side must also inspect
  // declarations on existing callers. They may still contain synced copies.
  if (spec.recordScope || spec.contextPolicy) {
    for (const caller of specs)
      for (const ref of caller.refFields)
        if (ref.target === spec.modulePath) checkScopedReference(spec, ref);
  }
  const index = buildReverseIndex(specs);
  return Object.freeze((index[spec.modulePath] || []).map((entry) => Object.freeze(entry)));
}

/** Loads the spec file in `moduleDir` and resolves it (see resolveSpec). */
function loadModuleSpec(project, moduleDir, { resolveUses = true, resolveRefs = true } = {}) {
  const specPath = findSpecFile(moduleDir);
  if (!specPath) {
    throw new UserError(
      `No spec file in ${path.relative(project.root, moduleDir) || moduleDir} — expected <entity>.spec.js.`
    );
  }
  const { raw, spec } = readNormalizedSpec(project, moduleDir, specPath);
  return resolveSpec({ moduleDir, rawSpec: raw, project, resolveUses, resolveRefs, normalized: spec });
}

/**
 * Loads and resolves every module spec in the project — the full tree,
 * not just whatever a particular `generate`/`add-iam` invocation is
 * targeting. The permission registry must reflect every permission the
 * project defines regardless of which single module a command happens to
 * be touching right now, or `kimepop generate <oneModule>` would silently
 * wipe every other module's permissions out of the registry.
 *
 * A spec that fails to resolve is skipped rather than thrown: building
 * the registry is best-effort, and `kimepop doctor` already reports a
 * broken spec on its own terms (see "Spec is invalid" in commands/doctor.js)
 * without this needing to duplicate that.
 */
function collectModuleSpecs(project, { resolveRefs = true, resolveUses = true } = {}) {
  const specs = [];
  for (const { moduleDir } of discoverModulesCached(project)) {
    try {
      specs.push(loadModuleSpec(project, moduleDir, { resolveRefs, resolveUses }));
    } catch {
      // Invalid spec — omitted from the registry until it's fixed.
    }
  }
  return specs;
}

// Compare the final mount points, including custom paths and parent routers.
// Two children may share a leaf when mounted under different parents.
function assertRouteAvailable(project, spec) {
  const route = (s) => s.routePath.toLowerCase().replace(/^\/+|\/+$/g, "");
  const existing = collectModuleSpecs(project, { resolveRefs: false, resolveUses: false })
    .find((other) => route(other) === route(spec));
  if (existing) {
    throw new UserError(
      `Module "${existing.modulePath}" already uses /${spec.routePath}. Choose another --plural or basePath.`
    );
  }
}

module.exports = {
  UserError,
  assertRouteAvailable,
  assertSafeName,
  resolveProject,
  resolveModule,
  findSpecFile,
  junctionTarget,
  loadSpec,
  discoverSpecModules,
  collectModuleSpecs,
  moduleNameIndex,
  forgetProjectCache,
  indexStagedReferences,
  resolveSpec,
  loadModuleSpec,
  MODULE_NAME_PATTERN,
};
