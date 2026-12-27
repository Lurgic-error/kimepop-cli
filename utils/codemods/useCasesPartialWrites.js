/** Preserve concurrent copy refreshes when an authored scaffold writes an entity. */
const { useCaseList } = require('../../generators/useCases');
const { actionFileList } = require('../../generators/actionFiles');
const { findSnippet, replaceSnippet } = require('./engine');
const { fileTarget, existing, stripComments } = require('./shared');

function targetFor(module, file, source) {
  const repo = `${module.naming.camelSingular}Repository`;
  const calls = source.match(new RegExp(`await ${repo}\\.(?:updateById|archiveById|restoreById)\\([\\s\\S]*?\\);`, 'g')) || [];
  if (calls.length !== 1) return null;
  const after = calls[0];
  if (!/\bprevious\b/.test(after)) return null;
  const before = after
    .replace(/^\s*previous,\n/gm, '\n')
    .replace(/^\s*changedFields: Object.keys\([^\n]+\),\n/gm, '\n')
    .replace(', { previous });', ');');
  return { ...fileTarget(module, file), before, after };
}

module.exports = {
  id: 'use-cases-partial-writes',
  description: 'Persist entity changes without overwriting concurrent copied-label refreshes',
  phase: 'code',
  targetFor,
  targets(ctx) {
    return ctx.modules.flatMap(module => {
      if (!module.spec) return [];
      const sources = [
        ...useCaseList(module.spec).map(u => [`use-cases/${u.file}`, u.source]),
        ...actionFileList(module.spec),
      ];
      return existing(sources.map(([file, source]) => targetFor(module, file, source)).filter(Boolean));
    });
  },
  isApplied(source, { after }) {
    return Boolean(findSnippet(stripComments(source), stripComments(after)));
  },
  apply(source, { before, after }) {
    // Check actual code as well as the original snippet: a comment quoting
    // the old call must not make a hand-written persistence path look safe.
    if (!findSnippet(stripComments(source), stripComments(before))) return null;
    return replaceSnippet(source, before, after);
  },
  manual({ after }) {
    return 'Pass the original stored record as previous when persisting a complete entity. ' +
      'For updates, also pass changedFields containing the intentional changes, including resolved copies. ' +
      'The generated call is:\n' + after + '\nKeep any authored session and other persistence options.';
  },
};
