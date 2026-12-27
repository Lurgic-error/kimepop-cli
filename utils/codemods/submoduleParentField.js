/**
 * submodule-parent-field (spec phase)
 *
 * kimepop 3.0.0 wrote sub-module specs with no field pointing at the parent
 * and a basePath equal to the folder name ("milestone"). 3.1.0 refuses to
 * load such a spec, and mounts sub-modules at their plural basePath
 * ("projects/milestones"). This codemod:
 *
 *   - adds `"parent": true` to the field named after the parent, leaving its
 *     `required` flag as it is; or, when there is no such field, inserts
 *     `"<parent>": { "type": "string", "required": false, "index": true, "parent": true }`
 *     as the first field. Not required, unlike what `add-sub-module` writes:
 *     records created under 3.0.0 have no parent value (mongoose strict mode
 *     dropped it), and a required field would make every one of them fail
 *     the entity's check on update, archive, restore and changeStatus. The
 *     result carries a follow-up: backfill, then set required: true;
 *   - moves `"basePath": "<folder>"` to the plural, in the spec and in the
 *     `basePath` the sub-module's index.js returns (the parent now mounts a
 *     sub-module at `built.basePath`, so the two must agree).
 */

const { findSnippet, replaceSnippet, matchingBrace } = require("./engine");
const { parentFieldOf, fileTarget, existing } = require("./shared");

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function matchesOf(source, regex) {
  return [...source.matchAll(regex)];
}

function staleBasePathRegex(folder) {
  return new RegExp(`(["']?basePath["']?\\s*:\\s*)(["'])${escape(folder)}\\2`, "g");
}

function desiredBasePath(module) {
  const raw = module.raw;
  if (raw && typeof raw.basePath === "string" && raw.basePath && raw.basePath !== module.folder) {
    return raw.basePath;
  }
  return module.naming.kebabPlural;
}

function basePathIsStale(source, module) {
  if (module.folder === module.naming.kebabPlural) return false;
  return matchesOf(source, staleBasePathRegex(module.folder)).length > 0;
}

const hasParentMarker = (source) => /["']?parent["']?\s*:\s*true\b/.test(source);

/** Whether the spec already declares a key named `field` (so the codemod marks it rather than adding it). */
const declaresField = (source, field) => new RegExp(`(["']?)\\b${escape(field)}\\1\\s*:`).test(source);

const specRel = (module) => `src/modules/${module.name}/${module.specPath.split(/[\\/]/).pop()}`;

function indentAt(source, offset) {
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
  return source.slice(lineStart).match(/^[ \t]*/)[0];
}

/** The `"key": "value"` entry a field literal declares, with its quoting, or null. */
function entryOf(text, key) {
  const matches = matchesOf(text, new RegExp(`(?<![\\w$])(["']?)${escape(key)}\\1\\s*:\\s*(["'])((?:[^"'\\\\]|\\\\.)*)\\2`, "g"));
  return matches.length === 1
    ? { start: matches[0].index, end: matches[0].index + matches[0][0].length, value: matches[0][3] }
    : null;
}

/** Removes one entry from an object literal's body, taking the comma that joined it. */
function removeEntry(text, entry) {
  let { start, end } = entry;
  const after = text.slice(end).match(/^\s*,\s*/);
  if (after) {
    end += after[0].length;
  } else {
    const before = text.slice(0, start).match(/,\s*$/);
    if (before) start -= before[0].length;
  }
  return text.slice(0, start) + text.slice(end);
}

/**
 * A parent field is a ref whose target resolveSpec fills in, so it may carry
 * neither `objectId` nor a target of its own (utils/spec.js#normalizeField).
 * 3.0.0 projects in the wild declare it as `{ type: "objectId", ref:
 * "<parent>" }` — marking that `parent: true` and leaving the rest would
 * write a spec the loader refuses, so the type and the target move with the
 * marker. Null when the target names something other than the parent, which
 * is not a parent field at all and belongs in a manual edit.
 */
function normalizeParentLiteral(body, parentNames) {
  const type = entryOf(body, "type");
  const target = entryOf(body, "ref") || entryOf(body, "to");
  if (!type && !target) return body; // no type key spelled out: leave it alone
  if (target && !parentNames.includes(String(target.value).toLowerCase())) return null;
  if (type && type.value !== "objectId" && type.value !== "ref" && type.value !== "string") return null;

  let out = body;
  if (target) out = removeEntry(out, target);
  const retyped = entryOf(out, "type");
  if (retyped && retyped.value === "objectId") {
    out = out.slice(0, retyped.start) + out.slice(retyped.start, retyped.end).replace("objectId", "ref") + out.slice(retyped.end);
  }
  return out;
}

/** Whether the field this codemod marks was declared as an objectId. */
function wasObjectId(source, field) {
  const objectForm = matchesOf(source, new RegExp(`(["']?)\\b${escape(field)}\\1\\s*:\\s*\\{`, "g"));
  if (objectForm.length !== 1) return false;
  const brace = objectForm[0].index + objectForm[0][0].length;
  const close = matchingBrace(source, brace - 1);
  if (close === -1) return false;
  const type = entryOf(source.slice(brace, close), "type");
  return Boolean(type) && type.value === "objectId";
}

/** The names a parent field's target may legitimately carry. */
function parentNamesOf(module) {
  return [
    module.parent.naming.camelSingular,
    module.parent.naming.camelPlural,
    module.parent.name,
    module.parent.folder,
  ]
    .filter(Boolean)
    .map((n) => String(n).toLowerCase());
}

function addParentField(source, field, module) {
  const key = new RegExp(`(["']?)\\b${escape(field)}\\1\\s*:`, "g");
  const keyed = matchesOf(source, key);

  if (keyed.length) {
    // The field exists: mark it. It must be one object literal we can see.
    const objectForm = matchesOf(source, new RegExp(`(["']?)\\b${escape(field)}\\1\\s*:\\s*\\{`, "g"));
    if (keyed.length !== 1 || objectForm.length !== 1) return null;
    const m = objectForm[0];
    const brace = m.index + m[0].length;
    const quote = m[1];
    const indent = indentAt(source, m.index);
    const close = matchingBrace(source, brace - 1);
    if (close === -1) return null;
    const body = normalizeParentLiteral(source.slice(brace, close), parentNamesOf(module));
    if (body === null) return null;
    return `${source.slice(0, brace)}\n${indent}  ${quote}parent${quote}: true,${body}${source.slice(close)}`;
  }

  const fields = matchesOf(source, /(["']?)\bfields\1\s*:\s*\{/g);
  if (fields.length !== 1) return null;
  const m = fields[0];
  const brace = m.index + m[0].length;
  const q = m[1];
  const indent = `${indentAt(source, m.index)}  `;
  const empty = /^\s*\}/.test(source.slice(brace));
  const entry = [
    `${indent}${q}${field}${q}: {`,
    `${indent}  ${q}type${q}: "string",`,
    `${indent}  ${q}required${q}: false,`,
    `${indent}  ${q}index${q}: true,`,
    `${indent}  ${q}parent${q}: true`,
    `${indent}}${empty ? "" : ","}`,
  ].join("\n");
  return `${source.slice(0, brace)}\n${entry}${source.slice(brace)}`;
}

module.exports = {
  id: "submodule-parent-field",
  description: "Declare the parent field (parent: true) and the plural basePath in every sub-module spec",
  phase: "spec",

  targets(ctx) {
    const out = [];
    for (const module of ctx.modules) {
      if (module.depth === 0 || !module.parent) continue;
      out.push({ ...fileTarget(module), file: module.specPath, kind: "spec" });
      out.push(...existing([{ ...fileTarget(module, "index.js"), kind: "index" }]));
    }
    return out;
  },

  isApplied(source, { module, kind }) {
    if (kind === "index") {
      return findSnippet(source, `basePath: "${desiredBasePath(module)}",`) !== null;
    }
    return hasParentMarker(source) && !basePathIsStale(source, module);
  },

  apply(source, { module, kind }) {
    if (kind === "index") {
      return replaceSnippet(
        source,
        `basePath: "${module.folder}",`,
        `basePath: "${desiredBasePath(module)}",`
      );
    }

    let out = source;
    if (!hasParentMarker(out)) {
      out = addParentField(out, parentFieldOf(module), module);
      if (out === null) return null;
    }
    const stale = basePathIsStale(out, module) ? matchesOf(out, staleBasePathRegex(module.folder)) : [];
    if (stale.length > 1) return null; // ambiguous, like any other snippet
    if (stale.length === 1) {
      out = out.replace(staleBasePathRegex(module.folder), `$1$2${module.naming.kebabPlural}$2`);
    }
    return out;
  },

  followUp(source, { module, kind }) {
    if (kind !== "spec" || hasParentMarker(source)) return null;
    const field = parentFieldOf(module);
    if (declaresField(source, field)) {
      // The field was there but typed objectId: converting it is a data
      // change as well, the same one objectid-to-ref reports elsewhere.
      if (!wasObjectId(source, field)) return null;
      return (
        `Existing ${module.naming.camelPlural} store ${field} as ObjectIds, and kimepop ids are strings, so ` +
        `until the stored values are converted the parent check reads those records as referring to nothing. ` +
        `Convert the column to strings (e.g. $toString in an aggregation pipeline, or a migration script) ` +
        `before relying on it.`
      );
    }
    return (
      `Existing ${module.naming.camelSingular} records have no ${field}. ` +
      `Backfill them, then set required: true on ${field} in ${specRel(module)}.`
    );
  },

  manual({ module, kind }) {
    const field = parentFieldOf(module);
    const rel = `src/modules/${module.name}`;
    if (kind === "index") {
      return (
        `In ${rel}/index.js, make the object returned by build${module.naming.singular}Module ` +
        `declare basePath: "${desiredBasePath(module)}" — the parent module now mounts each ` +
        `sub-module at its basePath, and the spec and API docs use that path.`
      );
    }
    return (
      `In ${rel}/${module.naming.camelSingular}.spec.js, declare the field that points at the parent ` +
      `${module.parent.naming.singular} with parent: true. If a "${field}" field exists, add ` +
      `"parent": true to it; otherwise add it as the first entry of "fields":\n` +
      `    "${field}": { "type": "string", "required": false, "index": true, "parent": true },\n` +
      `(not required yet: existing ${module.naming.camelSingular} records have no ${field}; backfill them, then set required: true)\n` +
      (module.folder !== module.naming.kebabPlural
        ? `and change "basePath": "${module.folder}" to "basePath": "${module.naming.kebabPlural}" ` +
          `(or remove basePath) so the sub-module mounts at ${module.parent.naming.kebabPlural}/${module.naming.kebabPlural}.`
        : "")
    );
  },
};
