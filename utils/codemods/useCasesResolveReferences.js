/**
 * use-cases-resolve-references (code phase)
 *
 * A module that declares a checked `ref` has its references verified — and
 * its copied labels filled — by `_generated/references.js`, called from the
 * create, bulk create and update use cases (design §2). Those are authored
 * files: `kimepop generate` re-renders them only while nobody has edited
 * them (commands/generate.js's wiring group), so a project whose use cases
 * were touched, or which predates `.kimepop/state.json` entirely, keeps use
 * cases that never check anything. This wires them.
 *
 * It also replaces the 3.1.0/3.2.0 `assertParentExists` helper in a
 * sub-module's create use cases: a `parent: true` field is now a ref, so the
 * parent's existence is one of the checks resolveReferences runs, and the
 * hand-rolled lookup would be a second, weaker copy of it (CLAUDE.md — one
 * derivation, one place). The helper's dependencies (the parent repository,
 * BusinessRuleError, ValidationError) are dropped from the barrel only when
 * nothing in the module's use cases still uses them, so a create use case
 * this codemod could not convert keeps working.
 *
 * The barrel is the group's anchor: a use case that starts destructuring
 * resolveReferences without the barrel supplying it would throw on every
 * create.
 */

const fs = require("fs");
const path = require("path");

const {
  findSnippet,
  replaceSnippet,
  replaceAll,
  appendToBlock,
  removeFromBlock,
  cutBlock,
  topLevelBlock,
  atSameLevelBefore,
  acceptanceProblem,
} = require("./engine");
const {
  namesOf,
  relationsOf,
  parentFieldOf,
  BASE_DEPS,
  fileTarget,
  existing,
  escapeRegex,
  stripComments,
  moduleScopeBinding,
} = require("./shared");

const REFERENCES = '"../_generated/references"';

const FILES = {
  create: (m) => `create${namesOf(m).S}.js`,
  createBulk: (m) => `create${namesOf(m).P}.js`,
  update: (m) => `update${namesOf(m).S}.js`,
  index: () => "index.js",
};

const factoryRegex = (name) =>
  new RegExp(`module\\.exports\\s*=\\s*function\\s+build${escapeRegex(name)}\\s*\\(\\s*\\{[^}]*\\}`);

const factoryFor = (module, kind) => {
  const { S, P } = namesOf(module);
  const name = kind === "createBulk" ? `create${P}` : kind === "update" ? `update${S}` : `create${S}`;
  return factoryRegex(`${name[0].toUpperCase()}${name.slice(1)}`);
};

/** The names the 3.1.0 parent check needed, which a converted use case no longer does. */
function parentDeps(module) {
  if (!module.parent) return [];
  return [`${module.parent.naming.camelSingular}Repository`, "BusinessRuleError", "ValidationError"];
}

/** Inserts `statement` on its own line above the line `anchor` starts on. */
function insertStatementAbove(source, anchor, statement) {
  const found = findSnippet(source, anchor);
  if (!found) return null;
  const lineStart = source.lastIndexOf("\n", found.start - 1) + 1;
  const indent = source.slice(lineStart).match(/^[ \t]*/)[0];
  return `${source.slice(0, lineStart)}${indent}${statement}\n\n${source.slice(lineStart)}`;
}

/**
 * Removes the `assertParentExists` helper, its leading comment and the blank
 * line after it. A file that has none is returned unchanged.
 */
function cutParentHelper(source) {
  const matches = [...source.matchAll(/async function assertParentExists\s*\(/g)];
  if (!matches.length) return source;
  if (matches.length > 1) return null;
  const start = matches[0].index;
  const open = source.indexOf("{", start);
  if (open === -1) return null;
  let depth = 0;
  let end = -1;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end === -1) return null;

  // Take the comment lines directly above the helper with it.
  let from = source.lastIndexOf("\n", start - 1) + 1;
  for (;;) {
    const previousStart = source.lastIndexOf("\n", from - 2) + 1;
    if (previousStart >= from || !/^[ \t]*\/\//.test(source.slice(previousStart, from))) break;
    from = previousStart;
  }
  return cutBlock(source, source.slice(from, end).trim());
}

/** Drops the parent-check dependencies the rewritten file no longer mentions. */
function dropUnusedParentDeps(module, kind) {
  return (out) => {
    const names = parentDeps(module);
    if (!names.length) return out;
    const factory = factoryFor(module, kind);
    const match = out.match(factory);
    const body = match ? out.slice(match.index + match[0].length) : out;
    const unused = names.filter((name) => !new RegExp(`\\b${escapeRegex(name)}\\b`).test(stripComments(body)));
    // A dependency this could not drop cleanly is left in place: it is dead
    // weight, not a broken wire, and the barrel keeps supplying it (see
    // parentWiringRemovable).
    return unused.length ? removeFromBlock(out, factory, unused) ?? out : out;
  };
}

/** The entity construction in a create use case, whichever variable it spreads. */
function entityCall(module, { bulk = false } = {}) {
  const { S } = namesOf(module);
  const copies = bulk ? "...copies[index], " : "...copies, ";
  const tail = bulk ? ".toObject()" : "";
  return ["data", "persistable"].map((variable) => ({
    before: `make${S}({ ...${variable}, createdBy: actor, lastModifiedBy: actor })${tail}`,
    after: `make${S}({ ...${variable}, ${copies}createdBy: actor, lastModifiedBy: actor })${tail}`,
  }));
}

/** Tries each [before, after] pair in turn; null when none matches. */
function firstMatch(out, pairs) {
  for (const { before, after } of pairs) {
    const next = replaceSnippet(out, before, after);
    if (next !== null) return next;
  }
  return null;
}

/** Nothing may be left calling the helper this codemod removed. */
const noParentHelperLeft = (out) => (/\bassertParentExists\b/.test(stripComments(out)) ? null : out);

/**
 * The names each chain introduces into the use case's own scope.
 * `index` is the bulk map's second parameter, which would shadow an outer
 * binding of that name inside the callback.
 */
const INTRODUCES = Object.freeze({
  create: ["copies"],
  createBulk: ["copies", "index"],
  update: ["copies", "applied"],
});

/**
 * Refuses a file that already uses one of the names this codemod would
 * introduce. A clash in the same block fails the engine's parse gate, but a
 * binding in an *enclosing* scope is legal JavaScript: the new declaration
 * simply shadows it, the file parses, isApplied accepts it, and a developer's
 * `const copies = Number(data.copies || 1)` silently becomes the resolved
 * copy fields on every create. Nothing here can tell which name the author
 * meant, so the file goes to a manual edit with the instructions that spell
 * the code out.
 *
 * Only a file that is not already converted reaches this (the engine and
 * wouldConvert both check isApplied first), so the generated shape's own use
 * of these names never trips it.
 */
const noNameClash = (kind) => (out) => {
  const body = stripComments(out);
  return INTRODUCES[kind].some((name) => new RegExp(`\\b${name}\\b`).test(body)) ? null : out;
};

function pairsFor(module, kind, { bulkCreate, removeParentWiring }) {
  const { S, P, policy } = namesOf(module);
  const parent = module.parent ? { field: parentFieldOf(module) } : null;

  if (kind === "create") {
    return [
      [noNameClash(kind)],
      [cutParentHelper],
      [
        (out) => {
          const resolve = "const copies = await resolveReferences({ next: data });";
          // The statement that reads `copies`, as the generator writes it.
          const entity = `const entity = make${S}(`;
          if (!findSnippet(out, entity)) return null;
          const call = parent ? `await assertParentExists(data.${parent.field});` : null;
          if (call && findSnippet(out, call)) {
            // `copies` is read where the entity is built, so the declaration
            // that replaces the parent check has to be a statement of the
            // same block. A call the developer moved inside a condition or a
            // loop is a manual edit, not a rewrite that would leave `copies`
            // out of scope at the only place that reads it.
            return atSameLevelBefore(out, call, entity) ? replaceSnippet(out, call, resolve) : null;
          }
          return insertStatementAbove(out, entity, resolve);
        },
      ],
      [(out) => firstMatch(out, entityCall(module))],
      [noParentHelperLeft],
      [dropUnusedParentDeps(module, kind)],
      [(out) => appendToBlock(out, factoryFor(module, kind), ["resolveReferences"])],
    ];
  }

  if (kind === "createBulk") {
    const loop = parent
      ? `for (const parentId of new Set(items.map((item) => item.${parent.field}))) {
        await assertParentExists(parentId);
      }`
      : null;
    const resolve = `// One query per target module for the whole batch, not one per item.
      const copies = await resolveReferencesMany(items);`;
    return [
      [noNameClash(kind)],
      [cutParentHelper],
      [
        (out) => {
          // The batch's copies are read by index where the entities are
          // built, so the declaration belongs on the `const entities` line's
          // own level — see create above.
          const entities = "const entities = items.map(";
          if (!findSnippet(out, entities)) return null;
          if (loop && findSnippet(out, loop)) {
            if (!atSameLevelBefore(out, loop, entities)) return null;
            return (
              replaceSnippet(out, `// One lookup per distinct parent, not one per item.\n      ${loop}`, resolve) ??
              replaceSnippet(out, loop, resolve)
            );
          }
          return insertStatementAbove(out, entities, resolve);
        },
      ],
      [
        (out) =>
          replaceSnippet(out, "items.map((data) =>", "items.map((data, index) =>") ??
          replaceSnippet(out, "items.map((data) => {", "items.map((data, index) => {") ??
          (findSnippet(out, "items.map((data, index)") ? out : null),
      ],
      [(out) => firstMatch(out, entityCall(module, { bulk: true }))],
      [noParentHelperLeft],
      [dropUnusedParentDeps(module, kind)],
      [(out) => appendToBlock(out, factoryFor(module, kind), ["resolveReferencesMany"])],
    ];
  }

  if (kind === "update") {
    const rebuild = `// Rebuild the entity from what is stored, then apply the change set —
      // never construct an entity from partial input (§9.3).
      const updatedEntity = make${S}(previous).update(changes, actor);`;
    const resolved = `// The checks read the record as it will be, so a rule a change set
      // leaves alone still holds, and the labels it copies come back with it.
      const copies = await resolveReferences({ next: { ...previous, ...changes }, previous });
      const applied = { ...changes, ...copies };`;
    return [
      [noNameClash(kind)],
      [
        (out) =>
          replaceSnippet(
            out,
            rebuild,
            `${resolved}\n\n      // Rebuild the entity from what is stored, then apply the change set —
      // never construct an entity from partial input (§9.3).
      const updatedEntity = make${S}(previous).update(applied, actor);`
          ) ??
          replaceSnippet(
            out,
            `const updatedEntity = make${S}(previous).update(changes, actor);`,
            `${resolved}\n\n      const updatedEntity = make${S}(previous).update(applied, actor);`
          ),
      ],
      // The event carries what was actually written, copies included.
      [
        (out) =>
          replaceSnippet(out, "previous,\n          changes,", "previous,\n          changes: applied,") ??
          replaceSnippet(out, "changes,\n          correlationId,", "changes: applied,\n          correlationId,"),
      ],
      [(out) => appendToBlock(out, factoryFor(module, kind), ["resolveReferences"])],
    ];
  }

  // use-cases/index.js
  const imported = bulkCreate
    ? `const { resolveReferences, resolveReferencesMany } = require(${REFERENCES});`
    : `const { resolveReferences } = require(${REFERENCES});`;
  const deps = bulkCreate ? ["resolveReferences", "resolveReferencesMany"] : ["resolveReferences"];

  const pairs = [
    [
      (out) => {
        if (moduleScopeBinding(out, "resolveReferences")) return out;
        for (const anchor of [`const { ${policy} } = require("../policies");`, 'require("../events");']) {
          const found = findSnippet(out, anchor);
          if (!found) continue;
          return `${out.slice(0, found.end)}\n${imported}${out.slice(found.end)}`;
        }
        return null;
      },
    ],
    [(out) => appendToBlock(out, BASE_DEPS, deps)],
  ];

  if (removeParentWiring) {
    // Cleanup, not wiring: a barrel that never carried the 3.1.0 parent
    // check (a 3.0.0 project, or one whose sub-module was written by hand)
    // is simply left as it is rather than refused.
    const names = parentDeps(module);
    const core = /const\s*\{[^}]*\}\s*=\s*require\(\s*["'](?:\.\.\/)+core["']\s*\)/;
    const baseDeps = BASE_DEPS;
    const unusedNames = ["BusinessRuleError", "ValidationError"];
    pairs.push(
      [(out) => cutBlock(out, `const { ${names[0]} } = require("../../repositories");`) ?? out],
      [(out) => removeFromBlock(out, core, unusedNames) ?? out],
      [(out) => removeFromBlock(out, baseDeps, unusedNames) ?? out]
    );
    for (const name of [`create${S}`, `create${P}`]) {
      pairs.push([
        (out) =>
          replaceSnippet(
            out,
            `const ${name} = require("./${name}")({ ...baseDeps, ${names[0]} });`,
            `const ${name} = require("./${name}")(baseDeps);`
          ) ?? out,
      ]);
    }
  }

  return pairs;
}

function calls(source, name) {
  return new RegExp(`\\b${name}\\s*\\(`).test(stripComments(source));
}

function isApplied(source, target) {
  const { kind, bulkCreate } = target;
  if (kind === "index") {
    const names = bulkCreate ? ["resolveReferences", "resolveReferencesMany"] : ["resolveReferences"];
    const baseDeps = topLevelBlock(source, BASE_DEPS);
    return (
      Boolean(baseDeps) &&
      names.every((name) => moduleScopeBinding(source, name) && new RegExp(`\\b${name}\\b`).test(baseDeps))
    );
  }
  return calls(source, kind === "createBulk" ? "resolveReferencesMany" : "resolveReferences");
}

function apply(source, target) {
  return replaceAll(source, pairsFor(target.module, target.kind, target));
}

/**
 * This file as the upgrade will leave it: the converted text when the edit is
 * one the engine would actually write, and the file unchanged otherwise.
 *
 * The acceptance test is the engine's own (utils/codemods/engine.js —
 * `acceptanceProblem`: it must parse, and isApplied must recognise it), not a
 * second opinion. A simulation that only asked "did apply return something?"
 * once said a create use case would convert while the engine refused the edit
 * for not parsing — and the barrel, told the parent wiring was free to go,
 * dropped the repository that unconverted file still calls.
 */
function wouldConvert(source, target) {
  if (isApplied(source, target)) return source;
  const next = apply(source, { ...target, removeParentWiring: false });
  if (next === null || next === source) return source;
  return acceptanceProblem({ isApplied }, next, target) === null ? next : source;
}

/**
 * Whether the parent-check wiring can leave the barrel: every use case of
 * the module, as this codemod would leave it, must have stopped using it.
 * A create use case the codemod cannot convert keeps the helper — and the
 * dependencies it calls.
 */
function parentWiringRemovable(module, bulkCreate) {
  const names = parentDeps(module);
  if (!names.length) return false;
  const dir = path.join(module.dir, "use-cases");
  if (!fs.existsSync(dir)) return false;

  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".js") && f !== "index.js")) {
    const full = path.join(dir, file);
    const source = fs.readFileSync(full, "utf8");
    const kind = Object.keys(FILES).find((k) => k !== "index" && FILES[k](module) === file);
    const next = kind ? wouldConvert(source, { file: full, module, kind, bulkCreate }) : source;
    const body = stripComments(next);
    if (names.some((name) => new RegExp(`\\b${escapeRegex(name)}\\b`).test(body))) return false;
  }
  return true;
}

module.exports = {
  id: "use-cases-resolve-references",
  description: "Check a module's references (and fill its copied labels) in create, bulk create and update",
  phase: "code",

  targets(ctx) {
    return ctx.modules.flatMap((module) => {
      const { refs } = relationsOf(ctx, module);
      if (!refs) return [];
      const bulkCreate = fs.existsSync(path.join(module.dir, "use-cases", FILES.createBulk(module)));
      const removeParentWiring = parentWiringRemovable(module, bulkCreate);
      return existing(
        Object.keys(FILES).map((kind) => ({
          ...fileTarget(module, "use-cases", FILES[kind](module)),
          kind,
          bulkCreate,
          removeParentWiring,
          // A use case calling the derived functions needs the barrel to inject them.
          group: module.dir,
          anchor: kind === "index",
        }))
      );
    });
  },

  isApplied,
  apply,

  manual(target) {
    const { module, kind, bulkCreate } = target;
    const { S, P, c } = namesOf(module);
    const rel = `src/modules/${module.name}/use-cases/${FILES[kind](module)}`;

    if (kind === "index") {
      const names = bulkCreate ? "resolveReferences, resolveReferencesMany" : "resolveReferences";
      return (
        `In ${rel}, import the derived reference checks and inject them:\n` +
        `  const { ${names} } = require("../_generated/references");\n` +
        `and add ${names} to baseDeps (after handleServiceError), so the create and update use cases receive them.` +
        (module.parent
          ? `\nOnce every create use case calls resolveReferences, the 3.1.0 parent check is redundant: drop ` +
            `${parentDeps(module)[0]}, BusinessRuleError and ValidationError from this barrel and pass plain ` +
            `baseDeps to create${S} and create${P} again.`
          : "")
      );
    }

    if (kind === "update") {
      return (
        `In ${rel}, add resolveReferences to the factory's destructured dependencies and check the references this ` +
        `update carries, after the record is loaded and before the entity is rebuilt:\n` +
        `  const copies = await resolveReferences({ next: { ...previous, ...changes }, previous });\n` +
        `  const applied = { ...changes, ...copies };\n` +
        `Then apply \`applied\` instead of \`changes\` — make${S}(previous).update(applied, actor) — and publish ` +
        `\`changes: applied\` on the event, so the copied labels are part of what was written.`
      );
    }

    const many = kind === "createBulk";
    const call = many
      ? `  const copies = await resolveReferencesMany(items);`
      : `  const copies = await resolveReferences({ next: data });`;
    const spread = many
      ? `  items.map((data, index) => make${S}({ ...data, ...copies[index], createdBy: actor, lastModifiedBy: actor }))`
      : `  make${S}({ ...data, ...copies, createdBy: actor, lastModifiedBy: actor })`;
    return (
      `In ${rel}, add ${many ? "resolveReferencesMany" : "resolveReferences"} to the factory's destructured ` +
      `dependencies and check the references before ${many ? "the entities are" : "the entity is"} built:\n${call}\n` +
      `then spread the copied labels into ${many ? "each entity" : "the entity"}:\n${spread}\n` +
      (module.parent
        ? `This replaces the assertParentExists helper: ${c} records point at their parent with a ref, which ` +
          `resolveReferences checks. Delete the helper and its call, and drop ${parentDeps(module)[0]}, ` +
          `BusinessRuleError and ValidationError from the factory's dependencies once nothing else uses them.`
        : "")
    );
  },
};
