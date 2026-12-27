/**
 * Facts several codemods need about a module, derived once here from the
 * codemod context (utils/codemods/context.js) rather than by each codemod.
 */

const fs = require("fs");
const path = require("path");

/** The actions every kimepop 3.0.0 spec was written with (it had no changeStatus). */
const ACTIONS_3_0_0 = ["find", "list", "create", "update", "archive", "restore", "delete"];

/** Names used in generated identifiers, e.g. Project / Projects / project / projectId. */
function namesOf(module) {
  const n = module.naming;
  return {
    S: n.singular,
    P: n.plural,
    c: n.camelSingular,
    id: n.idField,
    repo: `${n.camelSingular}Repository`,
    E: `${n.singular}Events`,
    policy: `assertCanAccess${n.singular}`,
  };
}

/** A module's direct sub-modules: child directories holding their own spec. */
function subModulesOf(ctx, module) {
  return ctx.modules.filter((m) => m.parent === module);
}

function hasStatuses(module) {
  return Array.isArray(module.raw?.statuses) && module.raw.statuses.length > 0;
}

/**
 * Whether the spec on disk declares the changeStatus action — explicitly, or
 * by having statuses and no actions list (the defaults include it).
 */
function declaresChangeStatus(module) {
  if (!hasStatuses(module)) return false;
  const actions = module.raw.actions;
  return !Array.isArray(actions) || actions.includes("changeStatus");
}

/**
 * The field a sub-module record uses to point at its parent: the one
 * already declared `parent: true`, else the one named after the parent.
 */
function parentFieldOf(module) {
  const fields = module.raw?.fields || {};
  const declared = Object.entries(fields).find(([, f]) => f && f.parent === true);
  if (declared) return declared[0];
  return module.parent.naming.camelSingular;
}

/** The use-case barrel's injected dependencies. */
const BASE_DEPS = /const\s+baseDeps\s*=\s*\{/;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The module-scope declaration binding `name`, or null: `const name = ...`,
 * or a destructuring `const { ..., name, ... } = ...` on one line or many,
 * from any require path. Only unindented declarations count, which is how a
 * module's top level is written.
 */
function moduleScopeBinding(source, name) {
  const n = escapeRegex(name);
  return source.match(
    new RegExp(`^(?:const|let|var)\\s+(?:\\{[^}]*?(?:^|[\\s,{:])${n}\\s*(?:,|\\}|=)[^}]*\\}|\\{[^}]*?(?:^|[\\s,{:])${n}\\s*\\}|${n}\\b)\\s*=[^;]*;?`, "m")
  );
}

/** Whether a use-cases barrel binds assertCanAccess<S> at module scope (from ../policies or any other path). */
function importsPolicy(source, module) {
  return Boolean(moduleScopeBinding(source, namesOf(module).policy));
}

/** Whether a use-cases barrel binds enforcePolicy at module scope (from core or core/utils/policy). */
function importsEnforcePolicy(source) {
  return Boolean(moduleScopeBinding(source, "enforcePolicy"));
}

/**
 * Whether a use-cases barrel injects the module policy: it imports
 * assertCanAccess<S> and core's enforcePolicy and puts both in baseDeps. All
 * are needed — a use case built from baseDeps that enforces the policy
 * otherwise calls undefined.
 */
function injectsPolicy(source, module) {
  const policy = escapeRegex(namesOf(module).policy);
  // Brace-counted and flat-only (utils/codemods/engine.js): a name inside a
  // nested literal is not a dependency this barrel supplies.
  const baseDeps = require("./engine").topLevelBlock(source, BASE_DEPS);
  return (
    importsPolicy(source, module) &&
    importsEnforcePolicy(source) &&
    Boolean(baseDeps) &&
    new RegExp(`\\b${policy}\\b`).test(baseDeps) &&
    /\benforcePolicy\b/.test(baseDeps)
  );
}

/**
 * Removes block comments and line comments, for textual checks. A `//` only
 * starts a comment at the start of a line or after whitespace or `;`, so a
 * URL inside a string ("http://...") is left alone. Not a JavaScript parser.
 */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[\s;])\/\/[^\n]*/g, "$1");
}

/**
 * What a module's relations are, read from the tolerant context rather than
 * a resolved spec — the reference codemods run on projects whose specs
 * kimepop has not finished patching yet.
 *
 * `refs` and `guards` are decided by generators/references.js, and the
 * reverse index by utils/references.js, so a codemod cannot disagree with
 * what the generator emits or with what the loader resolved (CLAUDE.md —
 * one derivation, one place). A module whose spec does not load has no
 * relations here; doctor reports the spec itself.
 */
function relationsOf(ctx, module) {
  const { hasReferenceChecks, hasReferenceGuards } = require("../../generators/references");
  const { buildReverseIndex } = require("../references");

  const spec = module.spec;
  if (!spec) return { refs: false, guards: false, sync: false };
  const specs = ctx.modules.map((m) => m.spec).filter((s) => s && s.modulePath);
  return {
    refs: hasReferenceChecks(spec),
    guards: hasReferenceGuards({ referencedBy: buildReverseIndex(specs)[spec.modulePath] || [] }),
    sync: (spec.refFields || []).some((ref) => ref.mode === "sync"),
  };
}

function fileTarget(module, ...segments) {
  return { file: path.join(module.dir, ...segments), module };
}

function existing(targets) {
  return targets.filter((t) => fs.existsSync(t.file));
}

module.exports = {
  ACTIONS_3_0_0,
  namesOf,
  subModulesOf,
  hasStatuses,
  declaresChangeStatus,
  parentFieldOf,
  moduleScopeBinding,
  importsPolicy,
  importsEnforcePolicy,
  injectsPolicy,
  escapeRegex,
  stripComments,
  relationsOf,
  BASE_DEPS,
  fileTarget,
  existing,
};
