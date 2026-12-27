/**
 * handlers-copy-sync (code phase)
 *
 * A ref with `mode: "sync"` keeps its copied labels current: when the target
 * record changes, this module's copies are rewritten. The subscriptions that
 * do it are derived into `_generated/copySync.js` and handed to
 * `buildMakeHandlers` as `sync` (design §2). The handlers file is authored
 * scaffold, written once, so a module that gains a sync ref after it was
 * scaffolded never passes it — and its copies silently go stale.
 *
 * Only a module that actually declares a sync ref is touched; everywhere
 * else the derived file exports an empty subscription list and there is
 * nothing to wire.
 */

const { findSnippet, replaceSnippet, replaceAll } = require("./engine");
const { namesOf, relationsOf, fileTarget, existing, stripComments } = require("./shared");

/** Exactly what templates/module/handlers/<camel>Handlers.js.ejs writes. */
const SYNC = `    // Derived from the spec: rewrites this module's copied labels when a
    // record it refers to with mode: "sync" changes (design §2). Empty
    // unless a ref declares one.
    sync: require("../_generated/copySync"),`;

const middlewareLine = (module) =>
  `middleware: [makeAuditHandler({ entityType: "${namesOf(module).S}" })],`;

module.exports = {
  id: "handlers-copy-sync",
  description: "Pass the derived copy-sync subscriptions to buildMakeHandlers",
  phase: "code",

  targets(ctx) {
    return ctx.modules.flatMap((module) => {
      if (!relationsOf(ctx, module).sync) return [];
      return existing([fileTarget(module, "handlers", `${module.naming.camelSingular}Handlers.js`)]);
    });
  },

  // The same textual test kimepop doctor's handlers.sync check applies, so a
  // module it accepts is never told to wire this again.
  isApplied(source) {
    return /\bsync\s*:/.test(stripComments(source));
  },

  apply(source, { module }) {
    return replaceAll(source, [
      [
        (out) => {
          const after = middlewareLine(module);
          const appended = replaceSnippet(out, after, `${after}\n\n${SYNC}`);
          if (appended !== null) return appended;
          // A hand-edited middleware list: put it above the subscribers
          // instead, which is where the template has it.
          const found = findSnippet(out, "subscribers: {");
          if (!found) return null;
          const lineStart = out.lastIndexOf("\n", found.start - 1) + 1;
          return `${out.slice(0, lineStart)}${SYNC}\n\n${out.slice(lineStart)}`;
        },
      ],
    ]);
  },

  manual({ module }) {
    return (
      `In src/modules/${module.name}/handlers/${module.naming.camelSingular}Handlers.js, pass the derived copy-sync ` +
      `subscriptions to buildMakeHandlers, beside middleware:\n` +
      `${SYNC.split("\n")
        .map((line) => `  ${line.trim()}`)
        .join("\n")}\n` +
      `Without it, a ${module.naming.camelSingular}'s copied labels stop following the records they came from.`
    );
  },
};
