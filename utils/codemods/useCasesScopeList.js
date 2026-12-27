// Lists are authored files. Only the two previously shipped, unmodified
// versions can be upgraded without guessing how local filtering should work.
const fs = require("node:fs");
const { generateUseCase } = require("../../generators/useCases");
const { findSnippet } = require("./engine");
const { namesOf, existing, fileTarget, stripComments } = require("./shared");
const controllers = require("./controllersPassActor");
const policies = require("./useCasesCallPolicy");

function legacy(module, withPolicy) {
  const { c, P, repo, policy } = namesOf(module);
  const { camelPlural } = module.naming;
  return `/**
 * Lists ${camelPlural} with pagination and filters.
 *
 * Generated once from ${c}.spec.js and then yours to edit.
 * Re-running \`kimepop generate\` will not overwrite this file.
 */
module.exports = function buildList${P}({
  ${repo},${withPolicy ? "\n  " + policy + "," : ""}
  handleServiceError,
}) {
  return async function list${P}({ filter, page, limit, sort, includeArchived${withPolicy ? ", actor = null" : ""} }) {
    try {${withPolicy ? "\n      // Row-level scoping by actor is not applied yet (roadmap phase 5); " + policy + " guards single-record reads." : ""}
      return await ${repo}.findAll({ filter, page, limit, sort, includeArchived });
    } catch (error) {
      return handleServiceError(error, "Could not list ${camelPlural}");
    }
  };
};
`;
}

// A preview may run before either prerequisite has been written. Only
// predict edits those codemods themselves can make to a stock project.
function wired(module) {
  const { P, c, repo, policy } = namesOf(module);
  const controller = fileTarget(module, "controllers", `list${P}.js`);
  const index = fileTarget(module, "use-cases", "index.js");
  if (!fs.existsSync(controller.file) || !fs.existsSync(index.file)) return false;
  const ready = (target, mod, kind, snippet) => {
    const source = fs.readFileSync(target.file, "utf8");
    const input = { ...target, kind };
    const next = mod.isApplied(source, input) ? source : mod.apply(source, input);
    return next && mod.isApplied(next, input) && findSnippet(stripComments(next), snippet);
  };
  return (
    ready(controller, controllers, "list", `${c}Services.list${P}({ ...query, actor: httpRequest.user });`) &&
    ready(
      index,
      policies,
      "index",
      `const list${P} = require("./list${P}")({ ${repo}, ${policy}, enforcePolicy, handleServiceError });`,
    )
  );
}

const lineEndings = (source, text) => (source.startsWith("/**\r\n") ? text.replace(/\n/g, "\r\n") : text);

// Match the complete original file, including the closing newline. Keep a
// developer's trailing line comments byte-for-byte. Any other edit or
// executable suffix needs review. Include all JavaScript line terminators.
function commentSuffix(source, stock) {
  const expected = lineEndings(source, stock);
  if (!source.startsWith(expected)) return null;
  const suffix = source.slice(expected.length);
  return suffix.split(/[\r\n\u2028\u2029]/).every((line) => !line.trim() || line.trimStart().startsWith("//"))
    ? suffix
    : null;
}

module.exports = {
  id: "use-cases-scope-list",
  description: "Apply record policies before computing list pages and totals",
  phase: "code",
  targets(ctx) {
    return existing(
      ctx.modules.map((module) => {
        const list = generateUseCase({ naming: module.naming }, "list");
        return { ...fileTarget(module, "use-cases", list.file), current: list.source };
      }),
    );
  },
  isApplied(source, { current, module }) {
    return commentSuffix(source, current) !== null && Boolean(wired(module));
  },
  apply(source, { current, module }) {
    const suffix = commentSuffix(source, legacy(module, false)) ?? commentSuffix(source, legacy(module, true));
    if (suffix === null || !wired(module)) return null;
    return lineEndings(source, current) + suffix;
  },
  manual({ module }) {
    const { P, policy, repo } = namesOf(module);
    return (
      `Review list${P} before serving records. Pass the authenticated actor from the controller, inject ${policy} and enforcePolicy in use-cases/index.js, and call ${repo}.findVisible with an async predicate. ` +
      `Await enforcePolicy(${policy}(actor, record)) for each candidate before pagination and counting. Skip authorization denials and propagate other errors. Preserve local filters and projections.`
    );
  },
};
