/**
 * register-change-status (code phase)
 *
 * `generate` writes change<S>Status.js for the use case and the controller
 * (they are new files), but the two barrels that compose them are authored
 * and already exist. This registers the new use case and controller in them,
 * in the position the 3.1.0 generator puts them: last.
 */

const fs = require("fs");
const path = require("path");

const { findSnippet, insertBeforeSnippet } = require("./engine");
const { namesOf, declaresChangeStatus, fileTarget } = require("./shared");
const useCasesCallPolicy = require("./useCasesCallPolicy");

/**
 * The generated change<S>Status use case enforces assertCanAccess<S>. When the
 * use-cases barrel neither injects it (with enforcePolicy) nor will once use-cases-call-policy
 * has run, registering the use case would give PATCH /:id/status a 500 —
 * so both barrels wait, and the route is simply absent until the edit.
 */
function policyNotInjected(module, barrelSource) {
  const { S, policy } = namesOf(module);
  const useCase = path.join(module.dir, "use-cases", `change${S}Status.js`);
  if (!fs.existsSync(useCase) || !fs.readFileSync(useCase, "utf8").includes(`${policy}(`)) return false;
  const barrel = path.join(module.dir, "use-cases", "index.js");
  if (barrelSource === undefined) {
    if (!fs.existsSync(barrel)) return true;
    barrelSource = fs.readFileSync(barrel, "utf8");
  }
  return !useCasesCallPolicy.barrelInjectsPolicy(barrelSource, module);
}

function snippets(module, kind) {
  const { S, c } = namesOf(module);
  if (kind === "use-cases") {
    return {
      freeze: `const ${c}Services = Object.freeze({`,
      requireLine: `const change${S}Status = require("./change${S}Status")(baseDeps);`,
      close: `}); module.exports = { ${c}Services };`,
      entry: `  change${S}Status,`,
    };
  }
  return {
    freeze: `const ${c}Controllers = Object.freeze({`,
    requireLine: null,
    close: `}); module.exports = { ${c}Controllers };`,
    entry: `  change${S}Status: require("./change${S}Status")({
    ${c}Services,
    validate: validators.validateChange${S}Status,
    handleControllerError,
  }),`,
  };
}

/** The use case composed in the barrel: `const change<S>Status = require("./change<S>Status")(...)`. */
function hasRequire(source, S) {
  return new RegExp(`const\\s+change${S}Status\\s*=\\s*require\\(\\s*["']\\./change${S}Status["']\\s*\\)`).test(source);
}

/** The entry in the object passed to Object.freeze. */
function hasEntry(source, S, kind) {
  if (kind === "controllers") {
    return new RegExp(`\\bchange${S}Status\\s*:\\s*require\\(\\s*["']\\./change${S}Status["']\\s*\\)`).test(source);
  }
  return new RegExp(`Object\\.freeze\\(\\s*\\{[^}]*\\bchange${S}Status\\b\\s*[,:}]`).test(source);
}

module.exports = {
  id: "register-change-status",
  description: "Register the changeStatus use case and controller in their barrels",
  phase: "code",

  /**
   * What decides a barrel is what is on disk: it is only ever pointed at a
   * change<S>Status.js that exists, so no upgrade can leave a require of a
   * file generate never wrote. A spec that declares changeStatus while the
   * file is missing (generate has not run) is reported, not patched.
   *
   * A module whose spec loads and does not declare changeStatus is not a
   * target even when change<S>Status.js exists: generate did not write that
   * file, the developer did, and wires it their own way (change-status-action
   * reports such a module). Only when the spec cannot be read at all does the
   * file on disk decide.
   */
  targets(ctx) {
    return ctx.modules.flatMap((m) => {
      const { S } = namesOf(m);
      return ["use-cases", "controllers"]
        .map((kind) => ({
          ...fileTarget(m, kind, "index.js"),
          kind,
          changeFile: path.join(m.dir, kind, `change${S}Status.js`),
          // The controller calls the use case, so the controllers barrel
          // is only patched together with the use-cases barrel.
          group: m.dir,
          anchor: kind === "use-cases",
        }))
        .filter((t) => declaresChangeStatus(m) || (!m.raw && fs.existsSync(t.changeFile)));
    });
  },

  isApplied(source, { module, kind }) {
    const { S } = namesOf(module);
    return (kind === "controllers" || hasRequire(source, S)) && hasEntry(source, S, kind);
  },

  apply(source, { module, kind, changeFile }) {
    if (!fs.existsSync(changeFile)) return null; // generate has not written it
    if (kind === "use-cases" && policyNotInjected(module, source)) return null;
    const { S } = namesOf(module);
    const s = snippets(module, kind);
    if (!findSnippet(source, s.freeze)) return null;

    let out = source;
    if (s.requireLine && !hasRequire(out, S)) {
      out = insertBeforeSnippet(out, s.freeze, `\n${s.requireLine}`);
      if (out === null) return null;
    }
    if (!hasEntry(out, S, kind)) out = insertBeforeSnippet(out, s.close, `\n${s.entry}`);
    return out;
  },

  manual({ module, kind, changeFile }) {
    const s = snippets(module, kind);
    const rel = `src/modules/${module.name}/${kind}/index.js`;
    const { S } = namesOf(module);
    const missing = fs.existsSync(changeFile)
      ? ""
      : `src/modules/${module.name}/${kind}/change${S}Status.js does not exist yet: run kimepop generate to write it first. Then:\n`;
    const policy = policyNotInjected(module)
      ? `change${S}Status calls ${namesOf(module).policy}, which src/modules/${module.name}/use-cases/index.js ` +
        `does not inject, so it was not registered (PATCH /:${module.naming.idField}/status would fail). ` +
        `First import ${namesOf(module).policy} from ../policies and enforcePolicy from core, and add both to baseDeps (see use-cases-call-policy). Then:\n`
      : "";
    return (
      missing +
      policy +
      (s.requireLine
        ? `In ${rel}, compose the change${S}Status use case (written by kimepop generate):\n` +
          `  ${s.requireLine}\n` +
          `and add it to the object passed to Object.freeze:\n${s.entry}`
        : `In ${rel}, add the change${S}Status controller (written by kimepop generate) to the ` +
          `object passed to Object.freeze:\n${s.entry}`)
    );
  },
};
