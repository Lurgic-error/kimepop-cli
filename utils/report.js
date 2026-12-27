/* Console reporting for the CLI. Kept in one place so output stays uniform. */

const { routePathOf } = require("./modulePaths");

const ESC = String.fromCharCode(27);
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, text) => (COLOR ? `${ESC}[${code}m${text}${ESC}[0m` : text);

const green = (t) => c("32", t);
const dim = (t) => c("2", t);
const bold = (t) => c("1", t);
const yellow = (t) => c("33", t);
const red = (t) => c("31", t);

function printNaming(spec) {
  const { naming } = spec;
  console.log(
    `${dim("naming")}  ${bold(naming.singular)} / ${bold(naming.plural)}   ` +
      `${dim("id")} ${naming.idField}   ${dim("route")} /api/v1/${routePathOf(spec)}`
  );
  console.log(
    dim("        pass --singular/--plural if that reads wrong for your domain")
  );
}

function list(label, files, colorFn) {
  if (!files.length) return;
  console.log(`\n${colorFn(label)} ${dim(`(${files.length})`)}`);
  for (const file of files.slice(0, 40)) console.log(`  ${file}`);
  if (files.length > 40) console.log(dim(`  ... and ${files.length - 40} more`));
}

function reportManifest({ title, manifest, dryRun, next = [] }) {
  const { written, overwritten, skipped, rerendered = [], refreshedSiblings } = manifest;

  console.log(
    `\n${dryRun ? yellow("DRY RUN - nothing written") : green("OK")}  ${bold(title)}`
  );

  // `overwritten` mixes two different facts — a _generated file rewrites
  // every run regardless, an authored one only because nobody had touched it
  // (commands/generate.js's rewritableFileGroups) — so `rerendered` (always a
  // subset) is split out into its own line rather than left indistinguishable
  // from the routine derived-file rewrite.
  const rerenderedSet = new Set(rerendered);
  const regenerated = overwritten.filter((f) => !rerenderedSet.has(f));

  list("created", written, green);
  list("regenerated", regenerated, yellow);
  list("re-rendered (untouched authored files)", rerendered, yellow);
  if (skipped.length) {
    console.log(`\n${dim(`kept ${skipped.length} authored file(s) untouched`)}`);
  }

  // Sibling refreshes (commands/emitReferencedBy.js's refreshCrossModuleDerived)
  // are summarised rather than listed file by file: a ref relationship
  // touches every other module's derived files too, and enumerating all of
  // them alongside the module(s) the command was actually about buried the
  // signal in noise (an 11-module project: ~51 lines here becoming ~267).
  if (refreshedSiblings && refreshedSiblings.modules) {
    const { modules, written: w, overwritten: o, rerendered: r, skipped: s } = refreshedSiblings;
    const parts = [`${w} created`, `${o} regenerated`];
    if (r) parts.push(`${r} re-rendered`);
    if (s) parts.push(`${s} kept`);
    console.log(
      `\n${dim(`refreshed ${modules} other module${modules === 1 ? "" : "s"} (${parts.join(", ")})`)}`
    );
  }

  if (next.length && !dryRun) {
    console.log(`\n${bold("Next")}`);
    for (const step of next) console.log(`  ${dim(">")} ${step}`);
  }
  console.log("");
}

module.exports = { reportManifest, printNaming, green, dim, bold, yellow, red };
