/**
 * objectid-to-ref (spec phase)
 *
 * Before 3.3.0 the only way to point at another module was an `objectId`
 * field with a `ref` — which kimepop never checked, never copied a label
 * from, and which types the column as an ObjectId although every kimepop id
 * is a string. 3.3.0 has real references (design §1), and the loader now
 * refuses an objectId whose `ref` names a module in the project, telling the
 * developer to use `ref(<module>)`. This converts those fields so an
 * existing project still loads:
 *
 *   { type: "objectId", ref: "client" }   ->  { type: "ref", to: "client" }
 *   "objectId(client)!"                   ->  "ref(client)!"
 *
 * Only a `ref` that names a module is converted — matched through
 * utils/project.js#moduleNameIndex, the same index the loader refuses on, so
 * the two cannot disagree. An objectId pointing at a foreign collection
 * kimepop knows nothing about is left exactly as it is.
 */

const { moduleNameIndex } = require("../project");
const { matchingBrace } = require("./engine");
const { escapeRegex } = require("./shared");

/** `objectId(client)`, `objectId(client)[]`, `objectId(client)!` — the --fields shorthand. */
const SHORTHAND = /^objectId\(\s*([^)\s]*)\s*\)(\[\])?(!)?$/;

const keyPattern = (name) => `(?<![\\w$])(["']?)${escapeRegex(name)}\\1\\s*:\\s*`;

/**
 * The fields this spec declares as an objectId pointing at a module of this
 * project, as [{ name, form: "object"|"shorthand", ref, target }].
 */
function convertibleFields(ctx, module) {
  const fields = module.raw && typeof module.raw === "object" ? module.raw.fields : null;
  if (!fields || typeof fields !== "object") return [];

  const byName = moduleNameIndex(ctx.project);
  const out = [];
  for (const [name, raw] of Object.entries(fields)) {
    let form = null;
    let ref = null;
    if (typeof raw === "string") {
      const match = raw.trim().match(SHORTHAND);
      if (match) {
        form = "shorthand";
        ref = match[1];
      }
    } else if (raw && typeof raw === "object" && raw.type === "objectId" && raw.ref) {
      form = "object";
      ref = String(raw.ref);
    }
    if (!form) continue;
    const target = byName.get(String(ref).toLowerCase());
    if (target) out.push({ name, form, ref, target });
  }
  return out;
}

/**
 * The spec's own `fields` literal, as { start, end } offsets, or null when it
 * is not spelled out. Everything below is searched inside it, so a
 * customActions `input` that declares a field of the same name — a perfectly
 * ordinary thing to do — is neither rewritten nor read as an ambiguous match
 * that would force a manual edit.
 */
function fieldsLiteral(source) {
  const matches = [...source.matchAll(new RegExp(`${keyPattern("fields")}\\{`, "g"))];
  if (matches.length !== 1) return null;
  const open = matches[0].index + matches[0][0].length - 1;
  const end = matchingBrace(source, open);
  return end === -1 ? null : { start: open, end };
}

/** Runs `find` over the spec's `fields` literal, with offsets back in `source`. */
function inFields(source, find) {
  const fields = fieldsLiteral(source);
  if (!fields) return null;
  const found = find(source.slice(fields.start, fields.end));
  if (!found) return null;
  return { ...found, start: found.start + fields.start, end: found.end + fields.start };
}

/** The `{ ... }` literal a field's key opens, as { start, end } offsets, or null. */
function fieldLiteral(source, name) {
  return inFields(source, (fields) => {
    const matches = [...fields.matchAll(new RegExp(`${keyPattern(name)}\\{`, "g"))];
    if (matches.length !== 1) return null;
    const open = matches[0].index + matches[0][0].length - 1;
    const end = matchingBrace(fields, open);
    return end === -1 ? null : { start: open, end };
  });
}

/** The string value a field's key is assigned, as { start, end } offsets, or null. */
function fieldString(source, name) {
  return inFields(source, (fields) => {
    const matches = [...fields.matchAll(new RegExp(`${keyPattern(name)}(["'])((?:[^"'\\\\]|\\\\.)*)\\2`, "g"))];
    if (matches.length !== 1) return null;
    const [match] = matches;
    return {
      start: match.index,
      end: match.index + match[0].length,
      text: match[0],
      quote: match[2],
      value: match[3],
    };
  });
}

/** Rewrites one field, or null when the spec does not spell it out the way this reads. */
function convertField(source, field) {
  if (field.form === "shorthand") {
    const found = fieldString(source, field.name);
    if (!found || !SHORTHAND.test(found.value)) return null;
    const [, , array = "", required = ""] = found.value.match(SHORTHAND);
    const next = found.text.replace(
      `${found.quote}${found.value}${found.quote}`,
      `${found.quote}ref(${field.target})${array}${required}${found.quote}`
    );
    return source.slice(0, found.start) + next + source.slice(found.end);
  }

  const literal = fieldLiteral(source, field.name);
  if (!literal) return null;
  let text = source.slice(literal.start, literal.end);

  const typeKey = [...text.matchAll(/(["']?)type\1\s*:\s*(["'])objectId\2/g)];
  const refKey = [...text.matchAll(new RegExp(`(["']?)ref\\1\\s*:\\s*(["'])${escapeRegex(field.ref)}\\2`, "g"))];
  if (typeKey.length !== 1 || refKey.length !== 1) return null;

  // Each key keeps the quoting style the spec file uses; only the words change.
  text = text.replace(typeKey[0][0], `${typeKey[0][1]}type${typeKey[0][1]}: ${typeKey[0][2]}ref${typeKey[0][2]}`);
  text = text.replace(refKey[0][0], `${refKey[0][1]}to${refKey[0][1]}: ${refKey[0][2]}${field.target}${refKey[0][2]}`);
  return source.slice(0, literal.start) + text + source.slice(literal.end);
}

/** Whether this field no longer declares an objectId in `source`. */
function converted(source, field) {
  if (field.form === "shorthand") {
    const found = fieldString(source, field.name);
    return Boolean(found) && !SHORTHAND.test(found.value);
  }
  const literal = fieldLiteral(source, field.name);
  if (!literal) return false;
  return !/(["']?)type\1\s*:\s*(["'])objectId\2/.test(source.slice(literal.start, literal.end));
}

const list = (fields) => fields.map((f) => f.name).join(", ");

module.exports = {
  id: "objectid-to-ref",
  description: "Convert objectId fields pointing at a kimepop module into ref fields",
  phase: "spec",

  targets(ctx) {
    return ctx.modules
      .map((module) => ({ file: module.specPath, module, fields: convertibleFields(ctx, module) }))
      .filter((target) => target.fields.length > 0);
  },

  isApplied(source, { fields }) {
    return fields.every((field) => converted(source, field));
  },

  apply(source, { fields }) {
    let out = source;
    for (const field of fields) {
      // Targets are read from the spec as it stood when the phase began, and
      // submodule-parent-field runs first: it converts a sub-module's
      // objectId parent field itself (a parent field may carry no target of
      // its own). A field that no longer declares an objectId is done.
      if (converted(out, field)) continue;
      out = convertField(out, field);
      if (out === null) return null;
    }
    return out;
  },

  /**
   * The conversion is a schema change: the column was an ObjectId and is now
   * a string, and nothing kimepop writes can know which stored values are
   * really ids of the target module.
   */
  followUp(source, { module, fields }) {
    const left = fields.filter((field) => !converted(source, field));
    if (!left.length) return null;
    fields = left;
    return (
      `Existing ${module.naming.camelPlural} store ${list(fields)} as ObjectIds, and kimepop ids are strings, so ` +
      `until the stored values are converted the checks read those records as referring to nothing: a create or ` +
      `update that repeats the old value is refused as "does not exist", and assertNotReferenced counts none of ` +
      `them — the record they point at can still be deleted or archived. Convert the column to strings before ` +
      `relying on either (e.g. $toString in an aggregation pipeline, or a migration script). The fields' ` +
      `\`example\` values still show an ObjectId; update them too.`
    );
  },

  manual({ module, fields }) {
    const rel = `src/modules/${module.name}/${module.naming.camelSingular}.spec.js`;
    return (
      `In ${rel}, ${fields.length === 1 ? "this field points" : "these fields point"} at a module of this project ` +
      `with objectId, which kimepop 3.3.0 refuses (its ids are strings). Declare ${fields.length === 1 ? "it" : "them"} ` +
      `as a reference instead (design §1):\n` +
      fields
        .map((f) =>
          f.form === "shorthand"
            ? `  ${f.name}: "ref(${f.target})"   (was "objectId(${f.ref})")`
            : `  ${f.name}: { type: "ref", to: "${f.target}" }   (was { type: "objectId", ref: "${f.ref}" })`
        )
        .join("\n") +
      `\nKeep the field's other options (required, index, array). Existing records store these as ObjectIds, so ` +
      `convert the stored values to strings as well.`
    );
  },
};
