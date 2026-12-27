// Reconcile one GUI build. Keep control activation, operation responses and
// test eligibility distinct. A 2xx alone says nothing about a persisted effect.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const {
  inspect,
  reconcile,
  render,
  writeNew,
  check,
} = require("./control-coverage.cjs");
const { read } = require("./control-indirect.cjs");
const { report } = require("./control-activation.cjs");

function table(rows) {
  return rows.map((row) => row.join("\t")).join("\n") + "\n";
}

function consolidate(index, pairs) {
  assert.ok(pairs.length, "Supply at least one trace");
  const raw = reconcile(
    index,
    pairs.map((p) => p.worker),
  );
  const activation = report(index, pairs);
  const {
    signature,
    webSignature,
    workers,
    excluded,
    observedRoutes,
    routes,
    declared,
  } = raw.summary;
  const successes = new Map();
  // A site's event stack is separate from a request's editor stack. Only
  // attribute a response to the worker that made that particular request.
  for (const [i, { worker }] of pairs.entries()) {
    if (!raw.workers[i].included) continue;
    for (const r of worker.network) {
      if (
        !r.stack.length ||
        r.status == null ||
        !(r.status >= 200 && r.status < 300)
      )
        continue;
      const key = r.route + " " + r.action;
      if (!successes.has(key)) successes.set(key, []);
      successes.get(key).push(worker.test);
    }
  }
  const gaps = [["type", "route or site", "action or kind"]];
  const responses = [
    [
      "route",
      "action",
      "effect",
      "editor 2xx",
      "rejected",
      "unknown or interrupted",
      "successful editor tests",
    ],
  ];
  const controls = [["site", "kind", "method", "result", "worker files"]];
  for (const row of activation.rows) {
    controls.push([row.site, row.kind, row.method, row.result, row.tests]);
    if (row.method === "pending") gaps.push(["control", row.site, row.kind]);
  }
  for (const entry of raw.operations) {
    const outcome = raw.outcomes.get(entry);
    if (!outcome) continue; // Unclassified requests remain in the summary.
    const { route, action, mode } = entry;
    const tests = successes.get(route + " " + action) || [];
    assert.equal(tests.length, outcome.editor);
    responses.push([
      route,
      action,
      mode,
      outcome.editor,
      outcome.error,
      outcome.uncertain,
      [...new Set(tests)].sort().join("; ") || "—",
    ]);
    if (!tests.length) gaps.push(["operation", route, action]);
  }
  const summary = {
    signature,
    webSignature,
    workers,
    excluded,
    ...activation.counts,
    routes,
    observedRoutes,
    operations: declared.operations,
    confirmed: declared.successfulEditorHTTP,
    unclassifiedRequests: declared.unclassifiedRequests,
  };
  const complete =
    summary.primary > 0 &&
    summary.operations > 0 &&
    observedRoutes === routes &&
    gaps.length === 1;
  const rendered = render(raw);
  const files = {
    "summary.json": JSON.stringify(summary, null, 2) + "\n",
    "controls.tsv": table(controls),
    "responses.tsv": table(responses),
    "gaps.tsv": table(gaps),
  };
  for (const file of ["routes.tsv", "workers.tsv", "outcomes.tsv"])
    files[file] = rendered[file];
  return { summary, complete, files };
}
if (require.main === module) {
  const { values } = parseArgs({
    options: {
      source: { type: "string", default: path.resolve(__dirname, "../..") },
      trace: { type: "string", multiple: true, default: [] },
      out: { type: "string" },
      check: { type: "string" },
    },
  });
  assert.ok(!(values.out && values.check), "Choose --out or --check");
  const roots = values.trace.map((dir) => fs.realpathSync(dir)).sort();
  assert.equal(new Set(roots).size, roots.length, "Duplicate trace directory");
  const result = consolidate(inspect(values.source), roots.flatMap(read));
  if (values.out) writeNew(values.out, result.files);
  if (values.check) check(values.check, result.files);
  process.stdout.write(result.files["summary.json"]);
  if (!result.complete) process.exitCode = 1;
}
module.exports = { consolidate };
