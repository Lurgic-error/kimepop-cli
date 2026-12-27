/**
 * change-status-action (spec phase)
 *
 * kimepop 3.0.0 had no changeStatus action, and wrote every spec with an
 * explicit `actions` list — so a 3.0.0 spec with statuses never gains the
 * action 3.1.0 adds by default. Since PATCH /:id now refuses `status`, such
 * a module would have no way to change status at all.
 *
 * Only the exact list 3.0.0 wrote (all seven actions) is extended. A list
 * the developer narrowed is a decision, reported rather than overridden.
 *
 * And only in a project that has not reached 3.1.0. From 3.1.0 on a new
 * spec is written with changeStatus, and an upgraded one has been through
 * this codemod, so the same seven actions there are what is left after the
 * developer took changeStatus out. Re-running upgrade must not put it back.
 *
 * Nor is a module that already has its own status route: a hand-written
 * use-cases/ or controllers/change<S>Status.js (Macho's appointment module
 * had one). Adding the action there would register a second
 * PATCH /:id/status behind the first, generate tests against a validator
 * the module does not use, and ask for a permission its route never checks.
 * That runs before generate, so any such file on disk is the developer's.
 */

const fs = require("fs");
const path = require("path");

const { ACTIONS_3_0_0, hasStatuses, namesOf } = require("./shared");
const { versionAtLeast } = require("../state");

/** The release that added the changeStatus action. */
const CHANGE_STATUS_SINCE = "3.1.0";

const QUOTE = `["']`;

/**
 * The actions list exactly as 3.0.0 wrote it — every action, in order —
 * whatever the quoting of the key and the values, the spacing, or a
 * trailing comma. A reordered or narrowed list does not match.
 */
function defaultListRegex() {
  const elements = ACTIONS_3_0_0.map((a) => `${QUOTE}${a}${QUOTE}`).join("\\s*,\\s*");
  return new RegExp(`(?<![\\w$])(["']?)actions\\1\\s*:\\s*\\[\\s*${elements}\\s*,?\\s*\\]`, "g");
}

/** "changeStatus" as an element of the actions array, not merely a word in the file. */
const CHANGE_STATUS_IN_ACTIONS = /(?<![\w$])(["']?)actions\1\s*:\s*\[[^\]]*["']changeStatus["']/;

/** The hand-written change<S>Status files a module already has, relative to the module. */
function handWrittenStatusChange(module) {
  const file = `change${namesOf(module).S}Status.js`;
  return ["use-cases", "controllers"]
    .map((dir) => `${dir}/${file}`)
    .filter((rel) => fs.existsSync(path.join(module.dir, rel)));
}

function indentAt(source, offset) {
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
  return source.slice(lineStart).match(/^[ \t]*/)[0];
}

function extendList(source) {
  const matches = [...source.matchAll(defaultListRegex())];
  if (matches.length !== 1) return null;
  const [m] = matches;
  const text = m[0];
  const open = text.indexOf("[");
  const firstElement = text.slice(open + 1).search(/\S/) + open + 1;
  const quote = text[firstElement];

  // Follow the file: the key's own indentation, and the elements' where the
  // list already spans lines, else one level deeper in the file's own unit.
  const keyIndent = indentAt(source, m.index);
  const elementIndent = text.slice(open, firstElement).includes("\n")
    ? indentAt(source, m.index + firstElement)
    : keyIndent + (keyIndent.includes("\t") ? "\t" : "  ");

  const elements = [...ACTIONS_3_0_0, "changeStatus"].map((a) => `${elementIndent}${quote}${a}${quote}`);
  const replacement = `${text.slice(0, open + 1)}\n${elements.join(",\n")}\n${keyIndent}]`;
  return source.slice(0, m.index) + replacement + source.slice(m.index + text.length);
}

module.exports = {
  id: "change-status-action",
  description: "Add the changeStatus action to specs with statuses that kimepop 3.0.0 wrote",
  phase: "spec",

  targets(ctx) {
    if (versionAtLeast(ctx.kimepopVersion, CHANGE_STATUS_SINCE)) return [];
    // A spec that does not load or resolve cannot say whether it has
    // statuses; report it rather than skip it.
    return ctx.modules
      .filter((m) => !m.spec || hasStatuses(m))
      .map((module) => ({ file: module.specPath, module }));
  },

  isApplied(source, { module }) {
    if (CHANGE_STATUS_IN_ACTIONS.test(source)) return true;
    // No actions key at all: the defaults already include changeStatus.
    return Boolean(module.raw && hasStatuses(module) && !Array.isArray(module.raw.actions));
  },

  apply(source, { module }) {
    if (!module.raw || !hasStatuses(module)) return null;
    if (handWrittenStatusChange(module).length) return null;
    return extendList(source);
  },

  manual({ module }) {
    const own = handWrittenStatusChange(module);
    if (own.length) {
      const { S } = namesOf(module);
      return (
        `${own.map((rel) => `src/modules/${module.name}/${rel}`).join(" and ")} ${own.length === 1 ? "exists" : "exist"}. ` +
        `This module already defines change${S}Status by hand. Adding the generated changeStatus action would ` +
        "register a second PATCH /:id/status. Either keep yours and leave `changeStatus` out of actions, or " +
        "delete yours and add it. (If yours is registered in routes/, tests/_generated/routes.test.js reports " +
        "that route as one the spec does not declare until you choose.)"
      );
    }
    return (
      `src/modules/${module.name}/${module.naming.camelSingular}.spec.js declares statuses but its ` +
      `"actions" list is not the one kimepop 3.0.0 wrote, so it was left alone. PATCH /:${module.naming.idField} ` +
      `no longer accepts status: add "changeStatus" to "actions" to get PATCH /:${module.naming.idField}/status ` +
      `(then run kimepop generate), or move status only through your own use cases (managedStatuses).`
    );
  },
};
