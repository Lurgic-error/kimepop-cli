/**
 * submodule-parent-exists (code phase)
 *
 * kimepop 3.0.0 let a sub-module record be created against a parent that
 * does not exist. 3.1.0's create use cases look the parent up first and
 * refuse with a BusinessRuleError (422), or a ValidationError (400) when the
 * parent id is not a non-empty string. This injects the parent repository,
 * BusinessRuleError and ValidationError, adds the assertParentExists helper and calls it.
 *
 * Since 3.3.0 the generator writes the check differently: a `parent: true`
 * field is a `ref` at the parent module, so the parent's existence is one of
 * the checks `_generated/references.js` runs (design §1, §2). This codemod
 * still brings a 3.0.0 project up to the 3.1.0 shape — the 3.3.0 reference
 * codemod then replaces it — and reads either shape as already applied, so
 * a project already on 3.3.0 is left alone rather than told to hand-write a
 * helper nothing generates any more.
 */

const fs = require("fs");
const path = require("path");

const { findSnippet, replaceAll, insertBeforeSnippet } = require("./engine");
const { namesOf, parentFieldOf, fileTarget, existing } = require("./shared");

function parentOf(module) {
  const camel = module.parent.naming.camelSingular;
  return { field: parentFieldOf(module), camel, repo: `${camel}Repository` };
}

function helper(parent) {
  return `  // The parent this record belongs to must exist before it is created.
  async function assertParentExists(id) {
    // Only a plain id reaches the lookup: an object here (e.g. { $regex })
    // would become a query operator and probe for records that exist.
    if (typeof id !== "string" || id === "") {
      throw new ValidationError("${parent.field} must be a non-empty string.", ["${parent.field}"]);
    }
    try {
      await ${parent.repo}.findById(id);
    } catch (error) {
      if (error?.name === "NotFoundError") {
        throw new BusinessRuleError(\`${parent.field} \${id} does not exist.\`, ["${parent.field}"]);
      }
      throw error;
    }
  }

`;
}

function signature(module, name, deps) {
  return `module.exports = function build${name[0].toUpperCase()}${name.slice(1)}({
${deps.map((d) => `  ${d},`).join("\n")}
}) {`;
}

function pairsFor(module, kind) {
  const { S, P, c, E, repo } = namesOf(module);
  const parent = parentOf(module);
  const before3 = [repo, `make${S}`, "eventsHandler", E, "makeEvent", "handleServiceError"];
  const after31 = [repo, parent.repo, `make${S}`, "eventsHandler", E, "makeEvent", "BusinessRuleError", "ValidationError", "handleServiceError"];

  if (kind === "create") {
    return [
      [
        `${signature(module, `create${S}`, before3)}
  return async function create${S}({ actor, data, correlationId = null }) {
    try {`,
        `${signature(module, `create${S}`, after31)}
${helper(parent)}  return async function create${S}({ actor, data, correlationId = null }) {
    try {
      await assertParentExists(data.${parent.field});
`,
      ],
    ];
  }

  if (kind === "createBulk") {
    return [
      [
        `${signature(module, `create${P}`, before3)}
  return async function create${P}({ actor, items, correlationId = null }) {
    try {`,
        `${signature(module, `create${P}`, after31)}
${helper(parent)}  return async function create${P}({ actor, items, correlationId = null }) {
    try {
      // One lookup per distinct parent, not one per item.
      for (const parentId of new Set(items.map((item) => item.${parent.field}))) {
        await assertParentExists(parentId);
      }
`,
      ],
    ];
  }

  // use-cases/index.js
  const pairs = [
    [
      `handleServiceError,
} = require(`,
      `handleServiceError,
  BusinessRuleError,
  ValidationError,
} = require(`,
    ],
    [
      `const { ${c}Repository } = require("../repositories");`,
      `const { ${c}Repository } = require("../repositories");
const { ${parent.repo} } = require("../../repositories");`,
    ],
    // baseDeps: BusinessRuleError and ValidationError go last before
    // handleServiceError, after whatever use-cases-call-policy already added.
    [(out) => insertBeforeSnippet(out, "handleServiceError, };", "\n  BusinessRuleError,\n  ValidationError,")],
  ];
  const useCases = path.join(module.dir, "use-cases");
  for (const name of [`create${S}`, `create${P}`]) {
    if (!fs.existsSync(path.join(useCases, `${name}.js`))) continue;
    pairs.push([
      `const ${name} = require("./${name}")(baseDeps);`,
      `const ${name} = require("./${name}")({ ...baseDeps, ${parent.repo} });`,
    ]);
  }
  return pairs;
}

const FILES = {
  create: (m) => `create${namesOf(m).S}.js`,
  createBulk: (m) => `create${namesOf(m).P}.js`,
  index: () => "index.js",
};

module.exports = {
  id: "submodule-parent-exists",
  description: "Check that a sub-module record's parent exists before creating it",
  phase: "code",

  targets(ctx) {
    return existing(
      ctx.modules
        .filter((m) => m.depth > 0 && m.parent)
        .flatMap((m) =>
          Object.entries(FILES).map(([kind, file]) => ({
            ...fileTarget(m, "use-cases", file(m)),
            kind,
            // A create use case using the parent repository needs the barrel to inject it.
            group: m.dir,
            anchor: kind === "index",
          }))
        )
    );
  },

  isApplied(source, { module, kind }) {
    if (kind === "index") {
      const { repo } = parentOf(module);
      // 3.3.0: the barrel injects the derived reference functions instead of
      // the parent repository, and the parent ref is one of their checks.
      if (source.includes('require("../_generated/references")')) return true;
      return (
        findSnippet(source, `const { ${repo} } = require("../../repositories");`) !== null &&
        source.includes(`${repo} })`)
      );
    }
    if (/\bresolveReferences(Many)?\(/.test(source)) return true;
    return /\bassertParentExists\(/.test(source) && /async function assertParentExists\b/.test(source);
  },

  apply(source, { module, kind }) {
    return replaceAll(source, pairsFor(module, kind));
  },

  manual({ module, kind }) {
    const { S, P } = namesOf(module);
    const parent = parentOf(module);
    const rel = `src/modules/${module.name}/use-cases/${FILES[kind](module)}`;
    if (kind === "index") {
      return (
        `In ${rel}, import BusinessRuleError and ValidationError from core and the parent repository:\n` +
        `  const { ${parent.repo} } = require("../../repositories");\n` +
        `add BusinessRuleError and ValidationError to baseDeps, and give the create use cases the parent repository:\n` +
        `  const create${S} = require("./create${S}")({ ...baseDeps, ${parent.repo} });\n` +
        `  const create${P} = require("./create${P}")({ ...baseDeps, ${parent.repo} });`
      );
    }
    const call =
      kind === "create"
        ? `  await assertParentExists(data.${parent.field});`
        : `  for (const parentId of new Set(items.map((item) => item.${parent.field}))) {\n    await assertParentExists(parentId);\n  }`;
    return (
      `In ${rel}, add ${parent.repo}, BusinessRuleError and ValidationError to the factory's dependencies, ` +
      `define this helper inside the factory:\n${helper(parent)}` +
      `and call it at the start of the use case, before any entity is built:\n${call}`
    );
  },
};
