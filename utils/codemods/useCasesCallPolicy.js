/**
 * use-cases-call-policy (code phase)
 *
 * kimepop 3.0.0 generated a policy per module — assertCanAccess<S> — and then
 * never called it. 3.1.0 injects it into every use case that loads a single
 * record and calls it straight after the load, before anything is returned
 * or changed — through core's enforcePolicy, which awaits the policy and
 * turns a `false` result into a 403. A 3.0.0 policy stub returns true, so an
 * upgraded project behaves exactly as before until a rule is written.
 */

const fs = require("fs");
const path = require("path");

const { replaceAll, replaceSnippet, findSnippet } = require("./engine");
const { corePaths } = require("../modulePaths");
const { namesOf, fileTarget, existing, importsPolicy, injectsPolicy, escapeRegex, moduleScopeBinding } = require("./shared");
const controllersPassActor = require("./controllersPassActor");

const MUTATING = { update: "Update", archive: "Archive", restore: "Restore", delete: "Delete" };
// How 3.0.0 loaded the record in each use case.
const LOADS_ARCHIVED = { update: true, archive: false, restore: true, delete: true, changeStatus: false };

/** Whether the find controller passes the actor, or will once controllers-pass-actor has run. */
function controllerPassesActor(module) {
  const target = { ...fileTarget(module, "controllers", `find${namesOf(module).S}.js`), kind: "find" };
  if (!fs.existsSync(target.file)) return true; // nothing calls find without an actor
  const source = fs.readFileSync(target.file, "utf8");
  if (controllersPassActor.isApplied(source, target)) return true;
  const next = controllersPassActor.apply(source, target);
  return next !== null && controllersPassActor.isApplied(next, target);
}

function fileFor(module, kind) {
  const { S } = namesOf(module);
  if (kind === "index") return "index.js";
  if (kind === "changeStatus") return `change${S}Status.js`;
  return `${kind}${S}.js`;
}

function loadLine(module, kind) {
  const { repo, id } = namesOf(module);
  return LOADS_ARCHIVED[kind]
    ? `const previous = await ${repo}.findById(${id}, { includeArchived: true });`
    : `const previous = await ${repo}.findById(${id});`;
}

/** The call a use case makes straight after loading `record`. */
function enforceCall(module, record) {
  const { c, policy } = namesOf(module);
  return `await enforcePolicy(${policy}(actor, ${record}), "You may not access this ${c}.");`;
}

/**
 * Adds `names` to the object literal matched by `blockRegex` (a factory's
 * destructured dependencies, baseDeps, or the names required from core),
 * each on its own line just before `handleServiceError,` — where the
 * generator puts them — skipping any already present. Null when the block or
 * its handleServiceError line is not there.
 */
function addBeforeHandleServiceError(source, blockRegex, names) {
  const match = source.match(blockRegex);
  if (!match) return null;
  const block = match[0];
  const missing = names.filter((n) => !new RegExp(`\\b${escapeRegex(n)}\\b`).test(block));
  if (!missing.length) return source;
  const line = block.match(/\n([ \t]*)handleServiceError,/);
  if (!line) return null;
  const insert = missing.map((n) => `\n${line[1]}${n},`).join("");
  const next = block.replace(line[0], `${insert}${line[0]}`);
  return source.slice(0, match.index) + next + source.slice(match.index + block.length);
}

/**
 * A use case's access to the policy and enforcePolicy.
 *
 * Normally both are injected: they join the factory's destructured
 * dependencies. A name the file already binds at module scope is never
 * added there — a destructured dependency of the same name would shadow the
 * import and be undefined wherever the factory is built without it (a
 * hand-written unit test). A use case that imports the policy itself keeps
 * doing so and imports enforcePolicy from core beside it.
 */
function giveAccess(module, factoryRegex) {
  const { policy } = namesOf(module);
  return (out) => {
    const binding = moduleScopeBinding(out, policy);
    if (!binding) {
      const unbound = [policy, "enforcePolicy"].filter((n) => !moduleScopeBinding(out, n));
      return addBeforeHandleServiceError(out, factoryRegex, unbound);
    }
    if (moduleScopeBinding(out, "enforcePolicy")) return out;
    const at = binding.index + binding[0].length;
    const core = corePaths(module.depth).corePath;
    return `${out.slice(0, at)}\nconst { enforcePolicy } = require("${core}/utils/policy");${out.slice(at)}`;
  };
}

/**
 * Enforces the policy on `record`: a bare, result-discarding call is replaced
 * in place, else the enforced call is inserted after `anchor`.
 *
 * A bare call is only replaced where it starts a statement — not
 * `policies.assertCanAccessX(...)`, whose `.` would become `policies.await`.
 * Any other call to the policy left in the file (a member call, a call on
 * something else) means the file is not what kimepop can safely rewrite:
 * null, a manual edit. An `await` landing in a sync function is caught by
 * the engine's parse check and becomes a manual edit too.
 */
function enforceAfter(module, record, anchor) {
  const { policy } = namesOf(module);
  const p = escapeRegex(policy);
  return (out) => {
    const statement = new RegExp(`(^|[;{}])([ \\t]*\\n?[ \\t]*)${p}\\(\\s*actor\\s*,\\s*${record}\\s*\\);`, "gm");
    const bare = [...out.matchAll(statement)];
    let next;
    if (bare.length === 1) {
      const [m] = bare;
      const at = m.index + m[1].length + m[2].length;
      next = out.slice(0, at) + enforceCall(module, record) + out.slice(m.index + m[0].length);
    } else if (bare.length === 0) {
      next = replaceSnippet(out, anchor, `${anchor}\n      ${enforceCall(module, record)}`);
    } else {
      return null;
    }
    if (next === null) return null;
    const enforced = new RegExp(`enforcePolicy\\(\\s*${p}\\(`, "g");
    const calls = new RegExp(`${p}\\s*\\(`, "g");
    return (next.match(calls) || []).length === (next.match(enforced) || []).length ? next : null;
  };
}

function pairsFor(module, kind, { imported = false } = {}) {
  const { S, P, repo, id, policy } = namesOf(module);
  const factory = (name) => new RegExp(`module\\.exports\\s*=\\s*function\\s+build${name}\\s*\\(\\s*\\{[^}]*\\}`);

  if (kind === "find") {
    const threeOh = `module.exports = function buildFind${S}({
  ${repo},
  handleServiceError,
}) {
  return async function find${S}({ ${id}, includeArchived = false }) {
    try {
      return await ${repo}.findById(${id}, { includeArchived });`;
    return [
      [
        (out) =>
          replaceSnippet(
            out,
            threeOh,
            `module.exports = function buildFind${S}({
  ${repo},
  ${policy},
  enforcePolicy,
  handleServiceError,
}) {
  return async function find${S}({ ${id}, includeArchived = false, actor = null }) {
    try {
      const record = await ${repo}.findById(${id}, { includeArchived });
      ${enforceCall(module, "record")}
      return record;`
          ) ??
          // Already loads into `record` and calls the policy bare: enforce it.
          (new RegExp(`\\b${escapeRegex(policy)}\\(actor, record\\);`).test(out)
            ? (() => {
                const given = giveAccess(module, factory(`Find${S}`))(out);
                // No anchor: only a bare statement call is replaced here.
                return given === null ? null : enforceAfter(module, "record", "\u0000")(given);
              })()
            : null),
      ],
    ];
  }

  if (kind === "index") {
    const pairs = [
      // enforcePolicy joins the names required from core — unless the file
      // already binds it (e.g. from core/utils/policy).
      [
        (out) =>
          moduleScopeBinding(out, "enforcePolicy")
            ? out
            : addBeforeHandleServiceError(out, /const\s*\{[^}]*\}\s*=\s*require\(\s*["'](?:\.\.\/)+core["']\s*\)/, ["enforcePolicy"]),
      ],
      // The policy is required right after the events require, whatever
      // that line takes from ../events.
      imported
        ? [(out) => out]
        : [
            (out) => {
              const events = [...out.matchAll(/^const\s[^;\n]*=\s*require\(\s*["']\.\.\/events["']\s*\);[ \t]*$/gm)];
              if (events.length !== 1) return null;
              const at = events[0].index + events[0][0].length;
              return `${out.slice(0, at)}\nconst { ${policy} } = require("../policies");${out.slice(at)}`;
            },
          ],
      [(out) => addBeforeHandleServiceError(out, /const\s+baseDeps\s*=\s*\{[^}]*\}/, [policy, "enforcePolicy"])],
    ];
    const useCases = path.join(module.dir, "use-cases");
    for (const name of [`find${S}`, `list${P}`]) {
      if (!fs.existsSync(path.join(useCases, `${name}.js`))) continue;
      pairs.push([
        (out) =>
          replaceSnippet(
            out,
            `const ${name} = require("./${name}")({ ${repo}, handleServiceError });`,
            `const ${name} = require("./${name}")({ ${repo}, ${policy}, enforcePolicy, handleServiceError });`
          ) ??
          replaceSnippet(
            out,
            `const ${name} = require("./${name}")({ ${repo}, ${policy}, handleServiceError });`,
            `const ${name} = require("./${name}")({ ${repo}, ${policy}, enforcePolicy, handleServiceError });`
          ) ??
          (findSnippet(out, `const ${name} = require("./${name}")({ ${repo}, ${policy}, enforcePolicy, handleServiceError });`) ? out : null),
      ]);
    }
    return pairs;
  }

  const action = kind === "changeStatus" ? `Change${S}Status` : `${MUTATING[kind]}${S}`;
  return [
    [giveAccess(module, factory(action))],
    [enforceAfter(module, "previous", loadLine(module, kind))],
  ];
}

function applyPolicy(source, target) {
  const { module, kind } = target;
  // find calls the policy with the actor its controller passes; while the
  // controller does not pass one, the policy would see null.
  if (kind === "find" && !controllerPassesActor(module)) return null;
  const imported = kind === "index" && importsPolicy(source, module);
  return replaceAll(source, pairsFor(module, kind, { imported }));
}

module.exports = {
  id: "use-cases-call-policy",
  description: "Inject assertCanAccess<Entity> into single-record use cases and enforce it after the load",
  phase: "code",

  targets(ctx) {
    return existing(
      ctx.modules.flatMap((m) =>
        ["find", "update", "archive", "restore", "delete", "changeStatus", "index"].map((kind) => ({
          ...fileTarget(m, "use-cases", fileFor(m, kind)),
          kind,
          // A use case calling the policy needs the barrel to inject it.
          group: m.dir,
          anchor: kind === "index",
        }))
      )
    );
  },

  isApplied(source, { module, kind }) {
    if (kind === "index") return injectsPolicy(source, module);
    // The policy's result must be enforced: a bare call discards `false`
    // and never awaits an async policy.
    return new RegExp(`\\bawait\\s+enforcePolicy\\(\\s*${escapeRegex(namesOf(module).policy)}\\(\\s*actor\\b`).test(source);
  },

  apply: applyPolicy,

  /** Whether this barrel injects the policy, or will once this codemod has run. */
  barrelInjectsPolicy(source, module) {
    if (injectsPolicy(source, module)) return true;
    const next = applyPolicy(source, { module, kind: "index" });
    return next !== null && injectsPolicy(next, module);
  },

  manual({ module, kind }) {
    const { policy, S } = namesOf(module);
    const rel = `src/modules/${module.name}/use-cases/${fileFor(module, kind)}`;
    if (kind === "index") {
      return (
        `In ${rel}, inject the module policy and core's enforcePolicy into the use cases that load one record:\n` +
        `  const { ${policy} } = require("../policies");\n` +
        `add enforcePolicy to the names required from core, add ${policy} and enforcePolicy to baseDeps, ` +
        `and to the dependencies passed to find${S} and list${namesOf(module).P}, e.g.\n` +
        `  const find${S} = require("./find${S}")({ ${module.naming.camelSingular}Repository, ${policy}, enforcePolicy, handleServiceError });`
      );
    }
    const loaded = kind === "find" ? "record" : "previous";
    const waitForController =
      kind === "find" && !controllerPassesActor(module)
        ? `\nFirst make controllers/find${S}.js pass the actor (see controllers-pass-actor): until it does, the policy would be called with a null actor.`
        : "";
    return (
      `In ${rel}, add ${policy} and enforcePolicy to the factory's destructured dependencies` +
      (kind === "find" ? `, add actor = null to the use case's parameters,` : "") +
      ` and enforce the policy immediately after the record is loaded, before it is returned or changed:\n` +
      `  ${enforceCall(module, loaded)}\n` +
      `(A bare ${policy}(actor, ${loaded}); call is not enough: it ignores a false result and never awaits an async policy.)` +
      waitForController
    );
  },
};
