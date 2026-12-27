/**
 * A snippet-matching codemod engine for `kimepop upgrade`.
 *
 * Authored files belong to the developer. A codemod may change one only
 * where it finds the exact code an earlier kimepop generated — compared with
 * whitespace normalised, so re-indentation or a formatter pass still match —
 * and otherwise reports precise manual instructions. No AST: a snippet either
 * matches exactly once or the file is left alone.
 *
 * @typedef {object} Codemod
 * @property {string} id
 * @property {string} description
 * @property {"spec"|"code"} phase
 * @property {(ctx: {project, modules: Array<object>}) => Array<{file: string, module}>} targets
 * @property {(source: string, target) => boolean} isApplied
 * @property {(source: string, target) => string|null} apply   // null = snippet not found
 * @property {(target) => string} manual                        // exact instructions
 * @property {(source: string, target) => string|null} [followUp] // work left after an applied edit
 *
 * A target is { file, module, ...codemod-specific keys }, optionally with
 * `group` and `anchor` (see runCodemods).
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

/**
 * Whether `source` compiles as CommonJS module code. The function wrapper
 * accepts what a module body may contain (a top-level return, and `await`
 * only where an async function allows it); nothing is executed.
 */
function compiles(source) {
  try {
    new vm.Script(`(async function () {\n${source.replace(/^#!.*/, "")}\n})`);
    return true;
  } catch {
    return false;
  }
}

function normalize(s) {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Collapses every whitespace run in `source` to one space, remembering for
 * each character of the result the index it came from in `source`.
 */
function normalizedWithMap(source) {
  let text = "";
  const map = [];
  let i = 0;
  while (i < source.length) {
    if (/\s/.test(source[i])) {
      const start = i;
      while (i < source.length && /\s/.test(source[i])) i++;
      text += " ";
      map.push(start);
    } else {
      text += source[i];
      map.push(i);
      i++;
    }
  }
  return { text, map };
}

/**
 * Locates `snippet` in `source` under whitespace normalisation.
 * Returns the original { start, end } offsets, or null when the snippet is
 * absent or occurs more than once — an ambiguous match is never edited.
 */
function findSnippet(source, snippet) {
  const needle = normalize(snippet);
  if (!needle) return null;
  const { text, map } = normalizedWithMap(source);
  const at = text.indexOf(needle);
  if (at === -1 || text.indexOf(needle, at + 1) !== -1) return null;
  const last = at + needle.length - 1;
  // A needle never starts or ends with a space, so both ends map to real
  // (non-whitespace) characters in the source.
  return { start: map[at], end: map[last] + 1 };
}

/** Replaces `before` with `after` if found under whitespace normalisation; returns null if not found. */
function replaceSnippet(source, before, after) {
  const found = findSnippet(source, before);
  if (!found) return null;
  return source.slice(0, found.start) + after + source.slice(found.end);
}

/**
 * Inserts `text` immediately after the code preceding `anchor` — i.e. before
 * the whitespace that separates it from the anchor. Used to append a line to
 * the end of a list without knowing what its last entry is.
 */
function insertBeforeSnippet(source, anchor, text) {
  const found = findSnippet(source, anchor);
  if (!found) return null;
  let p = found.start;
  while (p > 0 && /\s/.test(source[p - 1])) p--;
  return source.slice(0, p) + text + source.slice(p);
}

/**
 * The index just past the `}` matching the `{` at `open`, or -1. Strings,
 * template literals and comments are skipped, so a brace inside one does not
 * count — and anything this cannot read to the end of is -1, never a guess.
 *
 * Known blind spot: a regex literal. `/[{]/` or `/["]/` is read as a brace or
 * an unterminated string, because telling a regex literal from division needs
 * the parser this engine deliberately is not. The effect is a wrong block
 * end or a -1, both of which end in a manual edit rather than a bad write —
 * and the blocks these helpers read (a barrel's baseDeps, a factory's
 * destructured parameters) hold names, not expressions.
 */
function matchingBrace(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i);
      if (nl === -1) return -1;
      i = nl;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const end = endOfString(source, i);
      if (end === -1) return -1;
      i = end;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/** The index of the quote closing the string that opens at `at`, or -1. */
function endOfString(source, at) {
  const quote = source[at];
  for (let i = at + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === quote) return i;
    if (quote === "`" && ch === "$" && source[i + 1] === "{") {
      const close = matchingBrace(source, i + 1);
      if (close === -1) return -1;
      i = close - 1;
      continue;
    }
    if (quote !== "`" && ch === "\n") return -1; // unterminated: not something to edit
  }
  return -1;
}

/**
 * The block `blockRegex` opens (an object literal, a factory's destructured
 * dependencies): from the start of the match to the brace matching the
 * match's first `{`, counted rather than taken from the regex — a regex that
 * stops at the first `}` would otherwise report a nested literal as the whole
 * block, and an edit "at its end" would land inside that literal.
 *
 * `flat` says the block's own body holds no `{` at all, which is what the
 * generators write. A block that is not flat is never edited by the helpers
 * below: where exactly a name belongs in a hand-written shape is the
 * developer's decision, and guessing it wrong is a project that no longer
 * starts.
 */
function blockAt(source, blockRegex) {
  const match = source.match(blockRegex);
  if (!match) return null;
  const open = source.indexOf("{", match.index);
  if (open === -1) return null;
  const end = matchingBrace(source, open);
  if (end === -1) return null;
  return {
    text: source.slice(match.index, end),
    start: match.index,
    close: end - 1 - match.index,
    flat: !source.slice(open + 1, end - 1).includes("{"),
  };
}

/**
 * The block `blockRegex` opens with every nested literal taken out, so a name
 * that only appears inside one is not read as a dependency the block
 * supplies — which is all a codemod's isApplied may count. Null when there is
 * no block. Reading a block is safe where writing to it is not, which is why
 * this does not refuse a shape appendToBlock would.
 */
function topLevelBlock(source, blockRegex) {
  const block = blockAt(source, blockRegex);
  if (!block) return null;
  const text = block.text;
  let out = "";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      const end = text[i + 1] === "/" ? text.indexOf("\n", i) : text.indexOf("*/", i + 2) + 1;
      if (end <= 0) break;
      if (depth <= 1) out += text.slice(i, end + 1);
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const end = endOfString(text, i);
      if (end === -1) break;
      if (depth <= 1) out += text.slice(i, end + 1);
      i = end;
      continue;
    }
    if (ch === "{") {
      depth++;
      if (depth === 1) out += ch;
      continue;
    }
    if (ch === "}") {
      depth--;
      if (depth === 0) out += ch;
      continue;
    }
    if (depth <= 1) out += ch;
  }
  return out;
}

/**
 * The indentation of the line the one occurrence of `snippet` starts, or
 * null when it is absent, ambiguous, or does not start its own line.
 */
function lineIndentOf(source, snippet) {
  const found = findSnippet(source, snippet);
  if (!found) return null;
  const lineStart = source.lastIndexOf("\n", found.start - 1) + 1;
  const indent = source.slice(lineStart, found.start);
  return /^[ \t]*$/.test(indent) ? indent : null;
}

/**
 * The brace depth of `source` between two offsets: `net` where it ends and
 * `min` the lowest it reached. Strings and comments do not count. Null when
 * the scan cannot read a string or comment to its end.
 */
function braceSpan(source, from, to) {
  let depth = 0;
  let min = 0;
  for (let i = from; i < to; i++) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i);
      if (nl === -1 || nl >= to) return null;
      i = nl;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1 || end >= to) return null;
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const end = endOfString(source, i);
      if (end === -1 || end >= to) return null;
      i = end;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth < min) min = depth;
    }
  }
  return { net: depth, min };
}

/**
 * Whether `snippet` is a statement of the same block as `reference`, and one
 * that runs *before* it — which is what every caller here needs: each
 * replaces `snippet` with a `const` declaration that `reference` consumes, so
 * a statement in the wrong scope is out of scope, and one in the right scope
 * but below its reader is a temporal dead zone ("Cannot access 'copies'
 * before initialization"). The guard codemod needs the same: a refusal
 * inserted after the write has already let the write happen.
 *
 * Both halves of the brace count matter, and it is counted rather than
 * guessed from indentation. The depth between them must end where it started
 * AND never go below it: two *sibling* blocks — a statement at the end of
 * one, its reader at the start of the next — balance to zero (`}` then `{`)
 * while being different scopes entirely.
 */
function atSameLevelBefore(source, snippet, reference) {
  const a = findSnippet(source, snippet);
  const b = findSnippet(source, reference);
  if (!a || !b || a.end > b.start) return false;
  const span = braceSpan(source, a.end, b.start);
  return Boolean(span) && span.min >= 0 && span.net === 0;
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `name` is a property or binding of `block` (not merely a word in it). */
function bindsName(block, name) {
  return new RegExp(`(^|[\\s,{])${escapeRegex(name)}\\s*(,|\\}|:|$)`, "m").test(block);
}

/** The indentation of the last non-empty line before `close` in `block`. */
function propertyIndent(block, close) {
  const line = block.slice(0, close).match(/\n([ \t]*)\S[^\n]*$/);
  return line ? line[1] : "  ";
}

/**
 * Adds `names` to the end of the block `blockRegex` matches, each on its own
 * line — which is where the generators put a dependency they append (a
 * module's reference functions go after handleServiceError). Names already
 * bound are skipped; null when the block is not there.
 */
function appendToBlock(source, blockRegex, names) {
  const block = blockAt(source, blockRegex);
  if (!block || !block.flat) return null;
  const missing = names.filter((name) => !bindsName(block.text, name));
  if (!missing.length) return source;
  const indent = propertyIndent(block.text, block.close);
  let at = block.close;
  while (at > 0 && /\s/.test(block.text[at - 1])) at--;
  const next =
    block.text.slice(0, at) + missing.map((name) => `\n${indent}${name},`).join("") + block.text.slice(at);
  return source.slice(0, block.start) + next + source.slice(block.start + block.text.length);
}

/**
 * Removes `names` from the block `blockRegex` matches, line and all. A name
 * the block does not carry is simply not there; null when the block is not,
 * or when a name appears in it as something other than its own line.
 */
function removeFromBlock(source, blockRegex, names) {
  const block = blockAt(source, blockRegex);
  if (!block || !block.flat) return null;
  let text = block.text;
  for (const name of names) {
    const line = new RegExp(`\\n[ \\t]*${escapeRegex(name)}\\s*,`);
    if (!bindsName(text, name)) continue;
    if (!line.test(text)) return null;
    text = text.replace(line, "");
  }
  if (text === block.text) return source;
  return source.slice(0, block.start) + text + source.slice(block.start + block.text.length);
}

/**
 * Removes `snippet` together with its own line's indentation and the blank
 * line that follows it, so what is left reads as if the block had never been
 * written. Null when the snippet is absent, ambiguous, or shares its first
 * line with other code.
 */
function cutBlock(source, snippet) {
  const found = findSnippet(source, snippet);
  if (!found) return null;
  let start = found.start;
  while (start > 0 && source[start - 1] !== "\n") {
    if (!/[ \t]/.test(source[start - 1])) return null;
    start--;
  }
  let end = found.end;
  while (end < source.length && /[ \t]/.test(source[end])) end++;
  if (source[end] === "\n") end++;
  // Then any blank lines it was separated from the next statement by.
  let blank = /^[ \t]*\n/.exec(source.slice(end));
  while (blank) {
    end += blank[0].length;
    blank = /^[ \t]*\n/.exec(source.slice(end));
  }
  return source.slice(0, start) + source.slice(end);
}

/**
 * Applies a list of [before, after] replacements atomically: every snippet
 * must match, or nothing changes and null is returned.
 */
function replaceAll(source, pairs) {
  let out = source;
  for (const [before, after] of pairs) {
    out = typeof before === "function" ? before(out) : replaceSnippet(out, before, after);
    if (out === null) return null;
  }
  return out;
}

/** The changed lines between two versions, with one line of context. */
function changedRegion(before, after) {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const from = Math.max(0, head - 1);
  const slice = (lines) => lines.slice(from, lines.length - Math.max(0, tail - 1)).join("\n");
  return { before: slice(a), after: slice(b) };
}

/**
 * Runs codemods of one phase. Returns
 * [{ id, file, status: "applied"|"already"|"manual", instructions?, before?, after? }]
 *
 * Nothing is written until every target of a codemod has been computed, so
 * a codemod whose edits depend on each other across files can commit them
 * together. A target may carry `group` (any key) and `anchor: true`: the
 * files of a group are written only when every anchor in it — the file the
 * others depend on, e.g. the barrel that injects what the use cases now
 * call — ends up applied or already applied. Otherwise every file of the
 * group is reported as a manual edit and left unchanged, so an upgrade can
 * leave work to do by hand but never a half-wired module.
 */
async function runCodemods(codemods, ctx, { phase, dryRun = false } = {}) {
  const results = [];
  const root = ctx.project?.root || process.cwd();

  for (const mod of codemods) {
    if (phase && mod.phase !== phase) continue;
    const planned = mod.targets(ctx).map((target) => planTarget(mod, target, root));
    holdBackUnanchoredGroups(mod, planned);
    for (const { result, next, target } of planned) {
      if (result.status === "applied" && !dryRun) fs.writeFileSync(target.file, next, "utf8");
      results.push(result);
    }
  }

  return results;
}

/**
 * Why an edit may not be written, or null when it may: it must parse, and the
 * codemod's own check must recognise it as done. A codemod that simulates its
 * own edit (to decide something about another file) asks here rather than
 * re-deciding, so its idea of "this would convert" cannot drift from the
 * engine's (CLAUDE.md — one derivation, one place).
 */
function acceptanceProblem(mod, next, target) {
  if (String(target.file || "").endsWith(".js") && !compiles(next)) return "parse";
  if (!mod.isApplied(next, target)) return "recognise";
  return null;
}

const ACCEPTANCE_NOTES = Object.freeze({
  parse: "(kimepop's automatic edit of this file would not parse, so the file was left unchanged.)",
  recognise:
    "(kimepop's automatic edit of this file was not recognised as complete, so the file was left unchanged.)",
});

function manualResult(mod, target, file, note) {
  const instructions = mod.manual(target);
  return { id: mod.id, file, status: "manual", instructions: note ? `${instructions}\n${note}` : instructions };
}

/** Computes one target's outcome in memory. */
function planTarget(mod, target, root) {
  const file = path.relative(root, target.file);
  const plan = (result, next = null) => ({ mod, target, file, result, next });

  if (!fs.existsSync(target.file)) return plan(manualResult(mod, target, file));

  const source = fs.readFileSync(target.file, "utf8");
  if (mod.isApplied(source, target)) return plan({ id: mod.id, file, status: "already" });

  const next = mod.apply(source, target);
  if (next === null || next === source) return plan(manualResult(mod, target, file));

  const problem = acceptanceProblem(mod, next, target);
  if (problem) return plan(manualResult(mod, target, file, ACCEPTANCE_NOTES[problem]));

  // An applied edit can still leave the developer something to do (e.g.
  // backfill data before tightening a rule); it is reported, not hidden.
  const followUp = typeof mod.followUp === "function" ? mod.followUp(source, target) : null;
  return plan(
    { id: mod.id, file, status: "applied", ...(followUp ? { followUp } : {}), ...changedRegion(source, next) },
    next
  );
}

function holdBackUnanchoredGroups(mod, planned) {
  const groups = new Map();
  for (const p of planned) {
    if (p.target.group === undefined || p.target.group === null) continue;
    if (!groups.has(p.target.group)) groups.set(p.target.group, []);
    groups.get(p.target.group).push(p);
  }

  for (const members of groups.values()) {
    const anchors = members.filter((p) => p.target.anchor);
    const ready =
      anchors.length > 0 && anchors.every((p) => p.result.status === "applied" || p.result.status === "already");
    if (ready) continue;

    const blocking = anchors.filter((p) => p.result.status === "manual").map((p) => p.file);
    const note = blocking.length
      ? `(Left unchanged: it depends on ${blocking.join(", ")}, which needs a manual edit first. Make both edits together.)`
      : "(Left unchanged: the file it depends on could not be found. Make this edit together with that one.)";
    for (const p of members) {
      if (p.result.status !== "applied") continue;
      p.result = manualResult(mod, p.target, p.file, note);
      p.next = null;
    }
  }
}

module.exports = {
  normalize,
  findSnippet,
  replaceSnippet,
  insertBeforeSnippet,
  appendToBlock,
  removeFromBlock,
  cutBlock,
  topLevelBlock,
  matchingBrace,
  lineIndentOf,
  atSameLevelBefore,
  acceptanceProblem,
  replaceAll,
  runCodemods,
  compiles,
};
