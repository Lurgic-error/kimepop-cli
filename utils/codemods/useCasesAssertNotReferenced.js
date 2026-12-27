/**
 * use-cases-assert-not-referenced (code phase)
 *
 * When another module's ref declares `onDelete: "restrict"` (the default) or
 * `onArchive: "restrict"`, this module's records may not be deleted or
 * archived while those records still point at them. The refusal lives in
 * `_generated/referencedBy.js` and is called from the archive and delete use
 * cases (design §2) — authored files, so an existing project's copies never
 * gained the call. This adds it, straight after the policy is enforced and
 * before anything is written.
 *
 * Bulk archive and bulk delete go through the single-record use case, so
 * they are guarded by it rather than separately.
 *
 * The barrel is the group's anchor: a use case destructuring
 * assertNotReferenced that the barrel does not supply would throw on every
 * archive.
 */

const {
  findSnippet,
  replaceSnippet,
  replaceAll,
  appendToBlock,
  topLevelBlock,
  atSameLevelBefore,
  lineIndentOf,
} = require("./engine");
const {
  namesOf,
  relationsOf,
  BASE_DEPS,
  fileTarget,
  existing,
  escapeRegex,
  stripComments,
  moduleScopeBinding,
} = require("./shared");

const REFERENCED_BY = '"../_generated/referencedBy"';

const FILES = {
  archive: (m) => `archive${namesOf(m).S}.js`,
  delete: (m) => `delete${namesOf(m).S}.js`,
  index: () => "index.js",
};

/** How the generator loads the record in each of the two use cases. */
const loadLine = (module, kind) => {
  const { repo, id } = namesOf(module);
  return kind === "delete"
    ? `const previous = await ${repo}.findById(${id}, { includeArchived: true });`
    : `const previous = await ${repo}.findById(${id});`;
};

/** The statement the guard must run before: the write this use case makes. */
const writeLine = (module, kind) => {
  const { S, repo, id } = namesOf(module);
  return kind === "delete"
    ? `const result = await ${repo}.deleteById(${id});`
    : `const archivedEntity = make${S}(previous).archive(actor, reason);`;
};

const enforceLine = (module) => {
  const { policy, c } = namesOf(module);
  return `await enforcePolicy(${policy}(actor, previous), "You may not access this ${c}.");`;
};

/** The guard, as its two lines, so a caller can indent them like the file it edits. */
const guardLines = (module, kind) => [
  "// Refused while other modules' records still point at this one.",
  `await assertNotReferenced({ id: ${namesOf(module).id}, operation: "${kind}" });`,
];

const guard = (module, kind, indent) =>
  guardLines(module, kind)
    .map((line) => `${indent}${line}`)
    .join("\n");

const factoryRegex = (module, kind) => {
  const { S } = namesOf(module);
  const name = kind === "delete" ? `Delete${S}` : `Archive${S}`;
  return new RegExp(`module\\.exports\\s*=\\s*function\\s+build${escapeRegex(name)}\\s*\\(\\s*\\{[^}]*\\}`);
};

function pairsFor(module, kind) {
  if (kind !== "index") {
    return [
      // After the policy verdict, so a caller who may not touch the record
      // is refused before it learns what refers to it — and at the level the
      // write itself is on, so a policy call the developer moved inside a
      // condition cannot make the guard conditional too (an archive or
      // delete would then quietly bypass a `restrict` relation).
      [
        (out) => {
          const write = writeLine(module, kind);
          if (!findSnippet(out, write)) return null;
          const enforce = enforceLine(module);
          // The policy call as kimepop wrote it, or — only where the file
          // enforces no policy at all yet (a 3.0.0 use case that
          // use-cases-call-policy has not reached) — the load. A policy call
          // in any other shape is a manual edit: the guard must not run
          // before a verdict it cannot recognise, nor inside a block that
          // verdict was moved into.
          const anchor = findSnippet(out, enforce)
            ? enforce
            : /\benforcePolicy\s*\(/.test(stripComments(out))
              ? null
              : loadLine(module, kind);
          if (!anchor || !findSnippet(out, anchor) || !atSameLevelBefore(out, anchor, write)) return null;
          // Indented like the line it follows, rather than at the depth the
          // generator happened to write.
          const indent = lineIndentOf(out, anchor);
          if (indent === null) return null;
          return replaceSnippet(out, anchor, `${anchor}\n${guard(module, kind, indent)}`);
        },
      ],
      [(out) => appendToBlock(out, factoryRegex(module, kind), ["assertNotReferenced"])],
    ];
  }

  const { policy } = namesOf(module);
  return [
    [
      (out) => {
        if (moduleScopeBinding(out, "assertNotReferenced")) return out;
        const anchors = [
          'require("../_generated/references");',
          `const { ${policy} } = require("../policies");`,
          'require("../events");',
        ];
        for (const anchor of anchors) {
          const found = findSnippet(out, anchor);
          if (!found) continue;
          return `${out.slice(0, found.end)}\nconst { assertNotReferenced } = require(${REFERENCED_BY});${out.slice(found.end)}`;
        }
        return null;
      },
    ],
    [(out) => appendToBlock(out, BASE_DEPS, ["assertNotReferenced"])],
  ];
}

module.exports = {
  id: "use-cases-assert-not-referenced",
  description: "Refuse an archive or delete while other modules' records still reference the record",
  phase: "code",

  targets(ctx) {
    return ctx.modules.flatMap((module) => {
      if (!relationsOf(ctx, module).guards) return [];
      return existing(
        Object.keys(FILES).map((kind) => ({
          ...fileTarget(module, "use-cases", FILES[kind](module)),
          kind,
          group: module.dir,
          anchor: kind === "index",
        }))
      );
    });
  },

  isApplied(source, { kind }) {
    if (kind === "index") {
      const baseDeps = topLevelBlock(source, BASE_DEPS);
      return (
        Boolean(baseDeps) &&
        Boolean(moduleScopeBinding(source, "assertNotReferenced")) &&
        /\bassertNotReferenced\b/.test(baseDeps)
      );
    }
    return /\bassertNotReferenced\s*\(/.test(stripComments(source));
  },

  apply(source, { module, kind }) {
    return replaceAll(source, pairsFor(module, kind));
  },

  manual({ module, kind }) {
    const rel = `src/modules/${module.name}/use-cases/${FILES[kind](module)}`;
    if (kind === "index") {
      return (
        `In ${rel}, import the derived referenced-by guard and inject it:\n` +
        `  const { assertNotReferenced } = require("../_generated/referencedBy");\n` +
        `and add assertNotReferenced to baseDeps (after handleServiceError), so the archive and delete use cases ` +
        `receive it.`
      );
    }
    return (
      `In ${rel}, add assertNotReferenced to the factory's destructured dependencies and call it after the policy ` +
      `is enforced and before anything is written:\n${guard(module, kind, "  ")}\n` +
      `(Other modules' records point at this ${namesOf(module).c}; ${kind === "delete" ? "a delete" : "an archive"} ` +
      `must be refused while they do.)`
    );
  },
};
