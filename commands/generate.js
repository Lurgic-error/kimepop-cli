const path = require("path");
const fs = require("fs");
const os = require("os");

const {
  renderDirectory,
  writeGenerated,
  generatedBanner,
  isGeneratedPath,
} = require("../utils/fs");
const { recordAuthored, readState, hashContent } = require("../utils/state");
const { resolveProject, resolveSpec, collectModuleSpecs, UserError } = require("../utils/project");
const { usesReviews, installedReviewProtection, installedFieldProtection, installedScenarioPaths,
  installedRateCalculations } = require("../utils/reviewProtection");
const { usesClaims, installedClaims, usesWorkflowContext, installedWorkflowContext } = require("../utils/reviewProtection");
const { installedRelatedStatus } = require("../utils/reviewProtection");
const { usesDelegation, installedDelegation } = require("../utils/reviewProtection");
const { usesDecisions, installedDecisions } = require("../utils/reviewProtection");
const { usesCompensation, installedCompensation } = require("../utils/reviewProtection");
const { usesWorkflowEvents, installedWorkflowEvents } = require("../utils/reviewProtection");
const { usesConditionalPermission, usesConditionalRelated, installedConditionalPermission, usesDeadlineExtension, installedDeadlineExtension } = require("../utils/reviewProtection");

const { generateSchema } = require("../generators/schema");
const { generateFieldRules } = require("../generators/fieldRules");
const { generateValidators } = require("../generators/validators");
const { generateEvents } = require("../generators/events");
const { generateActionRegistry } = require("../generators/actionRegistry");
const {
  generateReferences,
  generateCopySync,
} = require("../generators/references");
const { actionFileList } = require("../generators/actionFiles");
const { generatePermissions } = require("../generators/permissions");
const { generateSwagger } = require("../generators/swagger");
const { generateModuleReadme } = require("../generators/docs");
const {
  generateEntityFixture,
  generateEntityTest,
  generateValidatorTest,
  generateRoutesTest,
  generateEventsTest,
  generateActionsTest,
} = require("../generators/tests");
const { useCaseList, generateUseCaseIndex } = require("../generators/useCases");
const {
  controllerList,
  generateControllerIndex,
} = require("../generators/controllers");
const { writeCrossModuleDerived } = require("./emitReferencedBy");

/**
 * Applies a module spec to disk.
 *
 * Derived files (everything under `_generated/`, plus docs/API.md and the
 * OpenAPI file) are rewritten on every run. Authored files — entity rules,
 * use cases, controllers, policies, handlers, README — are written once and
 * never clobbered, so the generator stays useful after day one. Two groups
 * of exceptions re-render while nobody has edited them (`rewritableFileGroups`
 * below, and see there for why the use-cases barrel and the use cases it
 * wires move together rather than file-by-file): a module README, and the
 * reference-wiring group (the use-cases barrel, the use cases whose factory
 * call it builds, and each custom action's use case).
 *
 * The spec is resolved (nesting depth, parent spec, route path) before
 * anything is written, so a spec that cannot be resolved — a sub-module
 * without its parent field, say — leaves the module directory untouched.
 */
async function applySpec({
  moduleDir,
  batchWrites,
  rawSpec,
  specPath,
  dryRun = false,
  force = false,
  project = resolveProject(moduleDir),
  // Skips step 1 below for a module the caller isn't otherwise touching —
  // used only by commands/emitReferencedBy.js's refreshCrossModuleDerived,
  // which re-applies every *other* module's spec so its reference-wiring
  // group (step 3) can re-render (task 7 IMPORTANT 3). Step 1's
  // renderDirectory writes any of entities/models/repositories/policies/
  // routes/handlers/validators/the module's own index.js that is *missing*,
  // regardless of why — so without this flag, deleting one of those by hand
  // from module B and then running an unrelated `add-module C` would
  // silently bring it back the moment B's turn in the refresh loop comes up.
  //
  // This flag does *not* reach step 3: every authored file that loop can
  // write when missing — every use case and controller (including a custom
  // action's), controllers/index.js, README.md, and the authored test stub —
  // still comes back for an unnamed sibling exactly as it would for the
  // module the caller named directly. For the use cases, controllers and
  // controllers/index.js that is deliberate (deleting one of those deletes a
  // working route, not merely scaffolding, and the reference-wiring group's
  // own atomicity check depends on the use cases it names actually being
  // present); README.md and the test stub are simply not distinguished from
  // them here, so they resurface too even though neither carries routing or
  // reference wiring — a real gap this flag does not close, left for a
  // future pass rather than papered over as intentional.
  //
  // Asymmetry worth knowing: this flag is set only inside
  // refreshCrossModuleDerived, so it is `generate <one>` (or `add-module`/
  // `add-sub-module`, which route through it for every module but the one
  // just applied) that leaves a sibling's deleted policy/entity/etc. alone.
  // A bare `kimepop generate` (no module named) still resurrects it, because
  // every module is "the one just applied" then — generateCommand.js's own
  // loop calls applySpec directly for each, with this flag left at its
  // default.
  skipAuthoredScaffold = false,
}) {
  const spec = resolveSpec({ moduleDir, rawSpec, project });
  const { naming } = spec;
  const testDependency = assertReviewProtection(project, spec);

  // `rerendered` is a subset of `overwritten`: authored files that followed
  // the spec while untouched (README, the reference-wiring group), reported
  // separately so "derived vs authored" stays legible in the console report
  // — `overwritten` on its own no longer distinguishes "this always
  // rewrites" (a _generated file) from "this only rewrote because nobody
  // had touched it" (see utils/report.js).
  const manifest = { written: [], skipped: [], overwritten: [], rerendered: [] };
  const projectRoot = project.root;
  const relSpec = path.relative(moduleDir, specPath) || `${naming.camelSingular}.spec.js`;

  // Only pristine status handlers can safely switch to a new routing
  // command. Preserve an authored handler that already implements it.
  const authoredHashes = batchWrites ? {} : readState(projectRoot).authored;
  const toPosix = (p) => p.split(path.sep).join("/");
  const isUntouched = (moduleRelative, content) => {
    const recorded = authoredHashes[toPosix(path.relative(projectRoot, path.join(moduleDir, moduleRelative)))];
    return Boolean(recorded) && recorded === hashContent(content);
  };
  if (require("../utils/documentOptions").enabled(spec)) {
    // Document routes reuse these read/restore policies. Never claim a
    // composed endpoint is protected if the host installs its own handler.
    const files = ["index.js", "routes/" + naming.camelSingular + "Routes.js"];
    for (const handler of [spec.files && "find"+naming.singular, spec.exportFields && "list"+naming.plural,
      spec.unarchive && "restore"+naming.singular].filter(Boolean)) {
      files.push("controllers/"+handler+".js", "use-cases/"+handler+".js");
    }
    if (spec.lockPublished) {
      for (const name of ["publish","unpublish"]) {
        const dir = path.join(moduleDir,"actions",name);
        if (!fs.existsSync(dir)) continue;
        if (!fs.lstatSync(dir).isDirectory()) throw new UserError("Review authored publication handlers.");
        for (const file of fs.readdirSync(dir)) files.push("actions/"+name+"/"+file);
      }
    }
    for (const rel of files) {
      const file = path.join(moduleDir, rel);
      if (!fs.existsSync(file)) continue;
      if (!fs.lstatSync(file).isFile() || !isUntouched(rel, fs.readFileSync(file, "utf8")))
        throw new UserError("Review authored " + rel + " before changing document routes. No handler was replaced.");
    }
  }
  if (spec.idempotencySeconds) {
    const required = ["index.js", "routes/" + naming.camelSingular + "Routes.js"];
    for (const action of ["create", "update", "find"]) if (spec.actions.includes(action)) {
      for (const folder of ["controllers", "use-cases"]) required.push(folder + "/" + action + naming.singular + ".js");
    }
    for (const rel of required) {
      const file = path.join(moduleDir, rel);
      if (!fs.existsSync(file)) continue;
      if (!fs.lstatSync(file).isFile() || !isUntouched(rel, fs.readFileSync(file, "utf8")))
        throw new UserError("Review authored " + rel + " before enabling request replay. No handler was replaced.");
    }
  }
  if (spec.softDelete) {
    for (const folder of ["controllers", "use-cases"]) for (const action of ["archive", "restore"]) {
      const rel = `${folder}/${action}${naming.singular}.js`;
      const file = path.join(moduleDir, rel);
      if (!fs.existsSync(file)) continue;
      if (!fs.lstatSync(file).isFile() || !isUntouched(rel, fs.readFileSync(file, "utf8")))
        throw new UserError("Review authored " + rel + " before enabling trash. No handler was replaced.");
    }
  }
  if (usesClaims(spec.workflowPolicy)) {
    for (const folder of ["controllers", "use-cases"]) {
      const rel = `${folder}/change${naming.singular}Status.js`;
      const file = path.join(moduleDir, rel);
      if (!fs.existsSync(file)) continue;
      const content = fs.readFileSync(file, "utf8");
      if (!isUntouched(rel, content) &&
          (!content.includes("reviewTask, claimVersion") ||
           folder === "use-cases" && !content.includes("reviewTask?.to ?? status")))
        throw new UserError("Reconcile authored " + rel + " with the reviewer claim handler before generating. No handler was replaced.");
    }
  }

  const templateData = moduleTemplateData(spec, relSpec);

  /* ---------- 1. authored scaffold (written once) ---------- */

  // Hashes of the authored files kimepop writes go to .kimepop/state.json,
  // so a later run can tell a file nobody has touched from one somebody
  // edited (utils/state.js).
  const authoredWrites = [];
  const writtenBefore = manifest.written.length;
  const overwrittenBefore = manifest.overwritten.length;

  if (!skipAuthoredScaffold) {
    await renderDirectory(
      path.join(__dirname, "..", "templates", "module"),
      moduleDir,
      templateData,
      { dryRun, force, manifest, root: projectRoot }
    );
  }

  if (!dryRun) {
    const rendered = [
      ...manifest.written.slice(writtenBefore),
      ...manifest.overwritten.slice(overwrittenBefore),
    ].filter((rel) => !isGeneratedPath(rel));
    for (const rel of rendered) {
      authoredWrites.push([rel, fs.readFileSync(path.join(projectRoot, rel), "utf8")]);
    }
  }

  /* ---------- 2. derived files (always rewritten) ---------- */

  const banner = (style = "js") => generatedBanner(style, relSpec);
  const derived = [
    ["_generated/schema.js", generateSchema(spec)],
    ["_generated/fieldRules.js", generateFieldRules(spec)],
    ["_generated/validators.js", generateValidators(spec)],
    ["_generated/events.js", generateEvents(spec)],
    ["_generated/permissions.js", generatePermissions(spec)],
    ["_generated/actions.js", generateActionRegistry(spec)],
    // Relations (design §2). referencedBy.js, the derived reference test and
    // docs/API.md also read this module's `referencedBy`, so they are written
    // below through writeCrossModuleDerived — the same call every *other*
    // module's copies go through when a sibling's refs change.
    ["_generated/references.js", generateReferences(spec)],
    ["_generated/copySync.js", generateCopySync(spec)],
    [`_generated/${naming.camelSingular}.swagger.js`, generateSwagger(spec)],
    ["tests/_generated/entityFixture.js", generateEntityFixture(spec)],
    ["tests/_generated/entity.test.js", generateEntityTest(spec)],
    ["tests/_generated/validators.test.js", generateValidatorTest(spec)],
    ["tests/_generated/routes.test.js", generateRoutesTest(spec)],
    ["tests/_generated/events.test.js", generateEventsTest(spec)],
    ["tests/_generated/actions.test.js", generateActionsTest(spec)],
    ...(require("../utils/requestTests").requested(spec)
      ? [["tests/_generated/httpReplay.js", fs.readFileSync(require.resolve("../generators/httpReplay"), "utf8")]]
      : []),
  ];

  for (const [relative, content] of derived) {
    await writeGenerated(path.join(moduleDir, relative), banner() + content, {
      dryRun,
      root: projectRoot,
      manifest,
    });
  }

  // referencedBy.js, tests/_generated/references.test.js and docs/API.md —
  // the files that depend on every other spec in the project.
  await writeCrossModuleDerived(spec, {
    moduleDir,
    specBasename: relSpec,
    root: projectRoot,
    dryRun,
    manifest,
  });

  /* ---------- 3. authored use cases, controllers and actions ---------- */

  const authored = authoredModuleFiles(spec);

  // The mount lives in a write-once scaffold. Update just its generated
  // literal when the route changes and its recorded hash still matches.
  const mount=path.join(moduleDir,"index.js");
  if (fs.existsSync(mount)) {
    const source=fs.readFileSync(mount,"utf8");
    const next=source.replace(/^(    basePath: )"[^"]+",$/m,(_,prefix)=>prefix+JSON.stringify(spec.basePath)+",");
    if (next!==source && isUntouched("index.js",source)) {
      await writeGenerated(mount,next,{dryRun,root:projectRoot,manifest});
      authoredWrites.push([path.relative(projectRoot,mount),next]);
    }
  }
  const { wiring, standalone } = rewritableFileGroups(spec);
  const wiringSet = new Set(wiring);
  const standaloneSet = new Set(standalone);

  // Atomic, computed once rather than file-by-file (see rewritableFileGroups
  // for why): every wiring-group member that already exists must already be
  // untouched, or none of them re-render this run. A member that does not
  // exist yet (a brand-new action, or bulk just turned on) is unaffected —
  // it is written once, normally, the first time it appears, whatever the
  // rest of the group's touched state is; kimepop doctor's own `wiring`
  // check already catches a new use case the (frozen) barrel never picked
  // up.
  const existingWiringMembers = wiring.filter((rel) => fs.existsSync(path.join(moduleDir, rel)));
  const wiringGroupUntouched =
    existingWiringMembers.length > 0 &&
    existingWiringMembers.every((rel) =>
      isUntouched(rel, fs.readFileSync(path.join(moduleDir, rel), "utf8"))
    );

  for (const [relative, content] of authored) {
    const target = path.join(moduleDir, relative);
    const rel = path.relative(projectRoot, target);
    const exists = fs.existsSync(target);
    if (!force && exists) {
      const follows = wiringSet.has(relative)
        ? wiringGroupUntouched
        : standaloneSet.has(relative) && isUntouched(relative, fs.readFileSync(target, "utf8"));
      if (!follows) {
        manifest.skipped.push(rel);
        continue;
      }
      manifest.rerendered.push(rel);
    }
    await writeGenerated(target, content, { dryRun, root: projectRoot, manifest });
    authoredWrites.push([rel, content]);
  }

  if (testDependency) {
    const {file, original, next} = testDependency;
    if (!fs.lstatSync(file).isFile() || fs.readFileSync(file, "utf8") !== original)
      throw new UserError("The service package changed. Review it before enabling HTTP scenarios.");
    await writeGenerated(file, next, { dryRun, root: projectRoot, manifest });
    authoredWrites.push(["package.json", next]);
  }
  if (batchWrites) batchWrites.push(...authoredWrites);
  else if (!dryRun) recordAuthored(projectRoot, authoredWrites);

  return { spec, manifest };
}

/**
 * Authored files that may be re-rendered while nobody has touched them,
 * grouped by whether a re-render must move together with a sibling's.
 *
 * `wiring`: the use-cases barrel and the use cases whose factory call it
 * builds — create, the bulk create, update, archive, delete. The barrel is
 * what actually *supplies* resolveReferences/resolveReferencesMany/
 * assertNotReferenced to each one (generators/useCases.js's
 * generateUseCaseIndex composes `baseDeps` and calls
 * `require("./create<S>.js")(baseDeps)`) — so if a ref makes a use case
 * start destructuring `assertNotReferenced` but the barrel that calls it is
 * left frozen (hand-edited, say, to wire in a new custom action — see
 * docs/generated-vs-authored.md), the two disagree at runtime
 * (`assertNotReferenced is not a function`) on every archive and delete,
 * not merely at doctor time. Task 7's first cut re-rendered each file in
 * this set independently and produced exactly that crash. So the group is
 * atomic: every member already on disk must already be untouched, or none
 * of them re-render — kimepop doctor's `references.wired` then reports the
 * resulting gap with "run `kimepop upgrade`" instead of a silent mismatch.
 *
 * `standalone`: README.md and each custom action's own use case
 * (actions/<name>/<key>.js). Neither has this coupling — a custom action's
 * use case is required directly by the always-regenerated
 * _generated/actions.js, which supplies resolveReferences/
 * assertNotReferenced fresh on every run and is never routed through
 * use-cases/index.js (CLAUDE.md) — so each file here follows the spec on
 * its own, independently of the wiring group and of each other.
 *
 * Controllers are deliberately in neither group: reference wiring is called
 * only from use cases (§9/§10 — a controller must not contain business
 * logic), so a ref appearing or changing never changes what a controller
 * file should contain.
 */
function rewritableFileGroups(spec) {
  const { naming } = spec;
  const S = naming.singular;
  const P = naming.plural;
  return {
    wiring: [
      "controllers/index.js",
      "use-cases/index.js",
      `use-cases/create${S}.js`,
      `use-cases/create${P}.js`,
      `use-cases/update${S}.js`,
      `use-cases/archive${S}.js`,
      `use-cases/delete${S}.js`,
    ],
    standalone: [
      "README.md",
      ...(spec.workflowPolicy ? [`use-cases/change${S}Status.js`] : []),
      ...(usesClaims(spec.workflowPolicy) ? [`controllers/change${S}Status.js`] : []),
      ...(spec.customActions || []).map((a) => `actions/${a.name}/${a.key}.js`),
    ],
  };
}

function moduleTemplateData(spec, relSpec) {
  const { naming } = spec;
  return {
    ...naming,
    Singular: naming.singular,
    Plural: naming.plural,
    camel: naming.camelSingular,
    basePath: spec.basePath,
    eventPrefix: naming.eventPrefix,
    specPath: relSpec,
    corePath: spec.corePath,
  };
}

/** The authored use cases, controllers, barrels, README, starter test and custom action files, relative to the module. */
function authoredModuleFiles(spec) {
  const { naming } = spec;
  return [
    ...useCaseList(spec).map((uc) => [`use-cases/${uc.file}`, uc.source]),
    ["use-cases/index.js", generateUseCaseIndex(spec)],
    ...controllerList(spec).map((c) => [`controllers/${c.file}`, c.source]),
    ["controllers/index.js", generateControllerIndex(spec)],
    ["README.md", generateModuleReadme(spec)],
    [`tests/${naming.camelSingular}.test.js`, authoredTest(spec)],
    ...actionFileList(spec),
  ];
}

/**
 * Every authored file this kimepop would write for a module, as
 * [[projectRelativePath, content]], computed without touching the module.
 * `kimepop upgrade` compares these with what is on disk: a file that still
 * equals kimepop's output is untouched and can be recorded as such.
 */
async function expectedAuthoredFiles({ moduleDir, rawSpec, specPath, project }) {
  const spec = resolveSpec({ moduleDir, rawSpec, project });
  const relSpec = path.relative(moduleDir, specPath) || `${spec.naming.camelSingular}.spec.js`;
  const relModule = path.relative(project.root, moduleDir);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-expected-"));
  try {
    const manifest = await renderDirectory(
      path.join(__dirname, "..", "templates", "module"),
      scratch,
      moduleTemplateData(spec, relSpec),
      { force: true }
    );
    const expected = new Map();
    for (const rel of manifest.written.filter((r) => !isGeneratedPath(r))) {
      expected.set(path.join(relModule, rel), fs.readFileSync(path.join(scratch, rel), "utf8"));
    }
    for (const [rel, content] of authoredModuleFiles(spec)) {
      expected.set(path.join(relModule, rel), content);
    }
    return [...expected];
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function authoredTest(spec) {
  const { naming } = spec;
  const S = naming.singular;

  return `const { make${S} } = require("../entities");
const entityFixture = require("./_generated/entityFixture");

// Add your own scenarios here. Only the example data follows the module spec.
describe("${S} business rules", () => {
  it("keeps the original author and edit history when a colleague reopens a record", () => {
    const author = { userId: "author" };
    const reviewer = { userId: "reviewer" };
    const original = make${S}({ ...entityFixture(), createdBy: author });
    const archived = original.archive(author, "Duplicate record");
    expect(() => archived.update({}, reviewer)).toThrow(/archived/);

    const reopened = make${S}(archived.toObject()).restore(reviewer);
    expect(reopened.${naming.idField}).toBe(original.${naming.idField});
    expect(reopened.createdBy).toEqual(author);
    expect(reopened.lastModifiedBy).toEqual(reviewer);
    expect(reopened.version).toBe(original.version + 2);
    expect(reopened.archiveReason).toBe(null);
    expect(reopened.isArchived).toBe(false);
    expect(archived.archiveReason).toBe("Duplicate record");
    expect(archived.isArchived).toBe(true);
  });
});
`;
}

// Targeted generation also refreshes shared actor files and sibling
// references. Check the project once, before any command writes. The
// single-spec check in applySpec also protects direct generator callers.
function assertReviewProtection(project, spec, checkSiblings = false) {
  const siblings = checkSiblings ? collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }) : [];
  const documents = require("../utils/documentOptions");
  if ([spec,...siblings].some(documents.enabled) && !documents.installed(project.coreDir))
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling document routes.");
  if (checkSiblings || spec?.softDelete) {
    // The proposed module has no file yet during add-module preflight.
    const trash = [spec, ...siblings].filter(m => m?.softDelete);
    if (trash.length && !require("../utils/reviewProtection").installedTrash(project.coreDir, trash.some(m => m.statuses?.length)))
      throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling trash.");
  }
  if ((spec?.idempotencySeconds || siblings.some(m => m.idempotencySeconds)) &&
      !require("../utils/reviewProtection").installedRequestReplay(project.coreDir))
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling request replay.");
  if ((spec?.contextPolicy || siblings.some(m => m.contextPolicy)) &&
      !require("../utils/reviewProtection").installedContextPolicy(project.coreDir))
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling a context policy.");
  if ((checkSiblings || spec?.recordScope) && !require("../utils/reviewProtection").installedRecordScope(project.coreDir) &&
      (spec?.recordScope || siblings.some(m => m.recordScope))) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling record access.");
  }
  const testDependency = require("../utils/requestTests").plan(project.root, [spec, ...siblings]);
  const scheduled = siblings.filter(m => m.schedule);
  if (spec?.schedule || scheduled.length) {
    const driver = JSON.parse(fs.readFileSync(path.join(project.root, "package.json"), "utf8")).kimepop?.database;
    if (!["postgres", "sqlite"].includes(driver))
      throw new UserError("Deadline checks require a dedicated SQLite or PostgreSQL service.");
    const read = file => {
      const full = path.join(project.coreDir, file);
      return fs.lstatSync(full, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(full, "utf8") : "";
    };
    const notices = spec?.schedule?.notification || scheduled.some(m => m.schedule.notification);
    const timers = [spec,...scheduled].filter(m => m?.schedule?.expireFrom);
    if (new Set(timers.map(m => m.modulePath || m.name)).size > 1 || timers.length && notices)
      throw new UserError("Use one expiry timer per service without other notification profiles.");
    if (!require("../templates/core/jobs/deadlines").supports(read, !!notices, timers.length > 0))
      throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling deadline checks.");
  }
  const related = module => usesWorkflowContext(module?.workflowPolicy, "@related.");
  if ((related(spec) || siblings.some(related)) && !installedRelatedStatus(project.coreDir)) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before using related statuses.");
  }
  const contextual = module => usesWorkflowContext(module?.workflowPolicy);
  if ((checkSiblings || contextual(spec)) && !installedWorkflowContext(project.coreDir) &&
      (contextual(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(contextual))) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before using workflow context.");
  }
  const leased = module => usesClaims(module?.workflowPolicy);
  if ((checkSiblings || leased(spec)) && !installedClaims(project.coreDir) &&
      (leased(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(leased))) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling reviewer claims.");
  }
  const delegated = module => usesDelegation(module?.workflowPolicy);
  if ((checkSiblings || delegated(spec)) && !installedDelegation(project.coreDir) &&
      (delegated(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(delegated)))
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling review delegation.");
  const decisions = module => usesDecisions(module?.workflowPolicy);
  if ((checkSiblings || decisions(spec)) && !installedDecisions(project.coreDir) &&
      (decisions(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(decisions)))
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling workflow decisions.");
  const recovery = module => usesCompensation(module?.workflowPolicy);
  if ((checkSiblings || recovery(spec)) && !installedCompensation(project.coreDir) &&
      (recovery(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(recovery)))
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling workflow compensation.");
  const events = module => usesWorkflowEvents(module?.workflowPolicy);
  const conditionalAccess = module => usesConditionalPermission(module?.workflowPolicy);
  const conditionalRelated = module => usesConditionalRelated(module?.workflowPolicy);
  if ((conditionalAccess(spec) || siblings.some(conditionalAccess)) &&
      !installedConditionalPermission(project.coreDir, conditionalRelated(spec) || siblings.some(conditionalRelated)))
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enforcing conditional permissions.");
  const extension = module => usesDeadlineExtension(module?.workflowPolicy);
  if ((checkSiblings || extension(spec)) && !installedDeadlineExtension(project.coreDir) &&
      (extension(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(extension)))
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enforcing deadline extensions.");
  if ((checkSiblings || events(spec)) && !installedWorkflowEvents(project.coreDir) &&
      (events(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(events)))
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before enabling workflow events.");
  const pinsReason = module => module?.scenarios?.some(s => s.expectedPath);
  if ((checkSiblings || pinsReason(spec)) && !installedScenarioPaths(project.coreDir) &&
      (pinsReason(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(pinsReason))) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before checking scenario reasons.");
  }
  const classified = module => module?.fields?.some(field => field.classification);
  const conditional = module => module?.fields?.some(field => field.requiredWhen || field.visibleWhen || field.mutableWhen);
  if ((checkSiblings || conditional(spec)) && !require("../utils/reviewProtection").installedFieldConditions(project.coreDir) &&
      (conditional(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(conditional))) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before generating conditional fields.");
  }
  const polymorphic = module => module?.fields?.some(field => field.type === "polymorphicRef");
  const junction = module => module?.refFields?.some(field => field.authorizeLink);
  if ((checkSiblings || junction(spec)) && !require("../utils/reviewProtection").installedJunctions(project.coreDir) &&
      (junction(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(junction))) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before using junctions.");
  }
  if ((checkSiblings || polymorphic(spec)) && !require("../utils/reviewProtection").installedPolymorphicProtection(project.coreDir) &&
      (polymorphic(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(polymorphic))) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before generating polymorphic references.");
  }
  const priced = module => module?.fields?.some(field => ["tierCharge", "countShare"].includes(field.computed?.op));
  if ((checkSiblings || priced(spec)) && !installedRateCalculations(project.coreDir) &&
      (priced(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(priced))) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before using tiered charges or count shares.");
  }
  if ((checkSiblings || classified(spec)) && !installedFieldProtection(project.coreDir) &&
      (classified(spec) || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false }).some(classified))) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before generating restricted fields.");
  }
  const proposed = usesReviews(spec?.workflowPolicy);
  if ((!checkSiblings && !proposed) || installedReviewProtection(project.coreDir)) return testDependency;
  if (proposed || collectModuleSpecs(project, { resolveRefs: false, resolveUses: false })
    .some(existing => usesReviews(existing.workflowPolicy))) {
    throw new UserError("Run kimepop upgrade --dry-run and upgrade the runtime before generating review workflows.");
  }
  return testDependency;
}

module.exports = { applySpec, expectedAuthoredFiles, assertReviewProtection };
