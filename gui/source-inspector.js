// Source previews are read-only. The caller supplies a module identity, never
// a file path, and receives public generated declarations rather than a file API.
const { UserError } = require("../utils/project");
const name = /^[A-Za-z][A-Za-z0-9_]*$/;
const protectedValue =
  /(?:secret|credential|password|token|private.?key|api.?key|authorization|encrypted|sensitive|(?:internal|inputOnly)"?\s*:\s*true|(?:classification|readPermission|writePermission|visibleWhen|mask|default)"?\s*:|-----BEGIN|:\/\/|eyJ[\w-]+\.eyJ|\ufffd)/i;

function selection(inspect, design) {
  if (
    !inspect ||
    Array.isArray(inspect) ||
    typeof inspect !== "object" ||
    Object.keys(inspect).some((k) => k !== "module" && k !== "field")
  )
    throw new UserError("Select a module and an optional field in this service.");
  const m = design.modules.find((m) => m.name === inspect.module);
  if (!m || (Object.hasOwn(inspect, "field") && !m.fields.some((f) => f.name === inspect.field)))
    throw new UserError("This selection no longer exists in the draft. Select the module or field again.");
  return m;
}

function boundedText(file) {
  if (!file || file.data.length > 256 * 1024 || file.data.includes(0)) return;
  return file.data.toString();
}

function safeText(file) {
  const raw = boundedText(file);
  if (!protectedValue.test(raw)) return raw;
}

// The generator loads JavaScript specs from its staging copy. Accept static
// declarations only. Preserve the complete prologue on later field edits.
function staticNodeSpec(text) {
  const trivia = /(?:\s+|\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?\*\/|(?:"use strict"|'use strict')\s*;?)/y;
  let end = 0;
  while (trivia.exec(text)) end = trivia.lastIndex;
  const body = /^(module\.exports\s*=\s*)(\{[\s\S]*\})\s*;?\s*$/.exec(text.slice(end));
  return body && { prefix: text.slice(0, end) + body[1], json: body[2], declaration: body[0] };
}

// Never import project JavaScript during inspection. A built-in IAM preset
// may use non-JSON literals. Load our shipped copy only after an exact match.
function readStaticNodeSpec(name, text) {
  if (["users", "roles", "sessions"].includes(name)) {
    const preset = require("node:path").join(__dirname, "../templates/presets/iam", name + ".spec.js");
    if (require("node:fs").readFileSync(preset, "utf8") === text)
      return { spec: structuredClone(require(preset)), prefix: "" };
  }
  const declaration = staticNodeSpec(text);
  if (declaration) {
    try {
      return { spec: JSON.parse(declaration.json), prefix: declaration.prefix };
    } catch {
      // Do not include a source excerpt in a diagnostic.
    }
  }
  throw new UserError("Module " + name + " needs a static module.exports JSON spec for inspection.");
}

function publicDefinition(rel, raw) {
  if (!raw) return false;
  if (!/\.spec\.(?:js|json)$/.test(rel)) return true;
  try {
    const spec = JSON.parse(rel.endsWith(".js") ? staticNodeSpec(raw)?.json : raw);
    // Check decoded names as well as raw text, including Unicode escapes.
    if (!spec?.fields || protectedValue.test(JSON.stringify(spec))) return false;
    if (spec.scenarios !== undefined || spec.ruleLibrary !== undefined) {
      // A removed field, scoped fact or locked policy must not reappear in
      // raw diff context after being withheld by the normal source editor.
      const mod = {
        name: spec.name,
        domain: spec.domain,
        iam: spec.iam,
        statuses: spec.statuses || [],
        fields: Object.entries(spec.fields).map(([name, field]) => ({ ...field, name })),
      };
      require("./domain-project").describeBehavior(spec, mod);
      if ((spec.scenarios !== undefined && !mod.behavior?.scenarios) ||
          (spec.ruleLibrary !== undefined && !mod.behavior?.ruleLibrary)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// Only return literal, typed declarations from the generator's schema block.
// No loading generated JavaScript and no inclusion of user methods, examples,
// defaults or arbitrary strings. Unknown declaration shapes are unavailable.
function nodeFields(file) {
  const raw = boundedText(file);
  if (!raw?.startsWith("/* kimepop:generated — do not edit.")) return;
  const lines = raw.split("\n");
  const from = lines.findIndex((s) => s.trim() === "/* ---------- domain fields ---------- */");
  const to = lines.findIndex((s, i) => i > from && s === "};");
  if (from < 0 || to <= from) return;
  const out = new Map(), names = new Set(), nested = [];
  for (let i = from + 1; i < to; i++) {
    const line = lines[i];
    const opening = /^  ([A-Za-z]\w*): \{ type: (\[?)new Schema\(\{$/.exec(line);
    const closing = /^\}, \{ _id: false, strict: "throw" \}\)(\]?)(?:, (?:required|immutable): true)*(, default: \[\])? \},$/.exec(line);
    if (closing) {
      if (!nested.length || nested.pop() !== !!closing[1]) return;
      // The generator initializes arrays to []. Exclude only that exact
      // built-in suffix from the file check. Never return the default line.
      if (closing[1] && closing[2]) lines[i] = line.replace(closing[2], "");
      continue;
    }
    if (!nested.length) {
      const key = /^  ([A-Za-z]\w*): /.exec(line)?.[1];
      if (key && names.has(key)) return;
      if (key) names.add(key);
    }
    if (opening) {
      nested.push(!!opening[2]);
      continue;
    }
    if (line.includes("new Schema(")) return;
    if (/^  [A-Za-z]\w*: \{ type: \[[A-Za-z]+\](?:, (?:required|immutable): true)*, default: \[\] \},$/.test(line))
      lines[i] = line.replace(", default: []", "");
    // Children use the same indentation and can repeat a top-level name.
    if (nested.length) continue;
    const match = line.match(
      /^  ([A-Za-z][A-Za-z0-9_]*): \{ type: (String|Number|Boolean|Date|Buffer|Object|Decimal128|\[(?:String|Number|Boolean|Date|Buffer|Object)\])(?:, (?:required|index|unique|lowercase|trim|uppercase|immutable): (?:true|false))*(?:, min: ([\d.e+-]{1,25}))?(?:, max: ([\d.e+-]{1,25}))? \},$/,
    );
    if (!match) continue;
    const [, field, type, min, max] = match;
    // Accept only the finite literals emitted by generators/schema.js. An
    // expression or an authored string must never become a source preview.
    if (min !== undefined || max !== undefined) {
      if (type !== "Number" && type !== "[Number]") continue;
      if ([min, max].some((n) => n !== undefined && (!Number.isFinite(Number(n)) || String(Number(n)) !== n)))
        continue;
    }
    out.set(field, line);
  }
  if (nested.length || protectedValue.test(lines.join("\n"))) return;
  return out;
}

function goFields(raw) {
  if (!raw?.startsWith("// Code generated by kimepop-go. DO NOT EDIT.")) return;
  const match = raw.match(/schema\.Decode\(`(\{[\s\S]*?\})`\)/);
  if (!match) return;
  try {
    const spec = JSON.parse(match[1]);
    const out = new Map();
    for (const [key, field] of Object.entries(spec.fields || {})) {
      if (!name.test(key) || protectedValue.test(JSON.stringify(field))) continue;
      const declaration = '    "' + key + '": ' + JSON.stringify(field, null, 2).replaceAll("\n", "\n    ");
      if (raw.includes(declaration)) out.set(key, declaration);
    }
    return out;
  } catch {
    return;
  }
}

function nodeDiff(old, next) {
  const a = old ? nodeFields(old) : new Map();
  const b = next ? nodeFields(next) : new Map();
  if (!a || !b) return;
  const lines = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(key) === b.get(key)) continue;
    if (a.has(key)) lines.push("- " + a.get(key));
    if (b.has(key)) lines.push("+ " + b.get(key));
  }
  const diff = lines.join("\n");
  if (diff && diff.length <= 65536) return diff;
}

function inspection({ inspect, before, after, design, go, files, delta }) {
  const m = selection(inspect, design);
  const prefix = (go ? "internal/modules/" : "src/modules/") + m.name + "/";
  const path = prefix + (go ? "module_gen.go" : "_generated/schema.js");
  const declaration = (state) => {
    const entry = state.sources.get(m.name);
    if (!entry || entry.spec.iam || entry.mod.domain === "iam" || entry.spec.contextPolicy || entry.spec.accessRules?.length) return;
    const keys = entry.mod.fields
      .filter(
        (f) => (!inspect.field || inspect.field === f.name) && !entry.mod.lockedIndexes?.includes(f.name),
      )
      .map((f) => f.name);
    const file = state.files.get(path);
    const available = go ? goFields(safeText(file)) : nodeFields(file);
    if (!available) return;
    const snippets = keys.map((k) => available.get(k)).filter(Boolean);
    const text = snippets.join("\n");
    if (text && text.length <= 65536) return text;
  };
  const proposed = declaration(after);
  // Report only generated module test paths found in this staged plan. Never
  // enumerate unrelated modules or return the test bodies and their fixtures.
  const tests = [];
  if (go && proposed) {
    const { generated } = require("./source-ownership");
    for (const file of ["module_gen_test.go", "fixtures_gen_test.go", "scenarios_gen_test.go", "http_scenarios_gen_test.go"]) {
      const rel = prefix + file;
      if (generated(rel, after.files.get(rel))) tests.push(rel);
    }
  }
  return {
    inspect,
    scope: design.name,
    revision: before.revision,
    runtime: go ? "go" : "node",
    definition: after.sources.get(m.name)?.rel,
    generated: { path, saved: declaration(before), proposed, ...(go ? { tests } : {}) },
    // The source review covers all modules. Keep dependency effects visible.
    files,
    delta,
  };
}
// A generated comparison can include only typed public declarations. Do not
// echo generated comments, examples or unknown properties into the preview.
function generatedFields(file, go) {
  if (!file) return new Map();
  const records = go ? goFields(safeText(file)) : nodeFields(file);
  if (!records) return;
  const fields = new Map();
  for (const [key, line] of records) {
    if (!go) {
      // nodeFields accepts a closed grammar with no free-form strings.
      fields.set(key, line.trim());
      continue;
    }
    const value = JSON.parse("{" + line + "}")[key];
    if (typeof value?.type !== "string" || !Object.hasOwn(require("../utils/spec").FIELD_TYPES, value.type)) continue;
    const flags = ["array", "required", "unique", "index", "immutable"].filter((k) => value[k] === true);
    for (const rule of ["min", "max", "minLength", "maxLength"])
      if (Number.isFinite(value[rule])) flags.push(rule + " " + value[rule]);
    fields.set(key, [key + ": " + value.type, ...flags].join(" · "));
  }
  return fields;
}
function generatedComparison({ old, next }, go, saved, proposed) {
  const a = generatedFields(old, go);
  const b = generatedFields(next, go);
  if (!a || !b) return;
  const known = (mod) => new Set(mod?.fields.map((f) => f.name));
  const left = known(saved), right = known(proposed);
  const locked = new Set([...(saved?.lockedIndexes || []), ...(proposed?.lockedIndexes || [])]);
  const lines = [];
  for (const key of new Set([...left, ...right])) {
    if (locked.has(key) || a.get(key) === b.get(key)) continue;
    if (left.has(key) && a.has(key)) lines.push("- " + a.get(key));
    if (right.has(key) && b.has(key)) lines.push("+ " + b.get(key));
  }
  return lines;
}
module.exports = { selection, inspection, nodeDiff, safeText, publicDefinition, staticNodeSpec, readStaticNodeSpec, generatedComparison };
