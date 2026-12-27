#!/usr/bin/env node
// Join the command index to the events of an actual test worker. The result is
// evidence of an interaction in a given editor. Service assertions remain in
// the named test. No test source or project code is evaluated from the target.
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { inspect, reconcile } = require("./control-coverage.cjs");
const matrix = require("./command-surfaces.cjs");

function tasks({ sites, workers }, rows = matrix) {
  return rows.map(({ location, view, test, host }) => {
    const file = "tests/browser/" + test + ".cjs";
    const matches = workers.filter((w) => w.test === file);
    const accepted = matches.filter(
      (w) => w.included && w.workerExit === 0 && w.errors.length === 0 && w.inputs > 0 && w.pages > 0,
    );
    const ids = accepted.length
      ? sites
          .filter((site) => site.primary && site.id.startsWith(view + ".js:") && site.tests.includes(file))
          .map((site) => site.id)
          .sort()
      : [];
    const hashes = new Set(accepted.map((w) => w.testHash));
    if (hashes.size > 1) throw Error("Cannot merge different versions of " + file);
    return {
      location,
      view: "gui/web/" + view + ".js",
      host: "gui/" + host + ".js",
      file,
      used: accepted.length,
      excluded: matches.length - accepted.length,
      hash: accepted[0]?.testHash || "—",
      state: ids.length ? "observed" : accepted.length ? "no editor gesture" : "no successful run",
      ids,
    };
  });
}
function tsv(rows, signature) {
  const header = [
    "task",
    "editor",
    "operation host",
    "test",
    "result",
    "eligible",
    "excluded",
    "editor control sites",
    "test SHA-256",
    "input signature",
  ];
  const cells = rows.map((r) => [
    r.location,
    r.view,
    r.host,
    r.file,
    r.state,
    r.used,
    r.excluded,
    r.ids.join("; ") || "—",
    r.hash,
    signature,
  ]);
  return [header, ...cells].map((line) => line.join("\t")).join("\n") + "\n";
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
  if (!values.trace.length || (values.out && values.check))
    throw Error("Choose at least one trace folder and a single output mode.");
  const index = inspect(values.source);
  const logs = values.trace.flatMap((dir) =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f.name), "utf8"))),
  );
  const result = reconcile(index, logs);
  const rows = tasks(result);
  const table = tsv(rows, index.signature);
  if (values.out) fs.writeFileSync(values.out, table, { mode: 0o600, flag: "wx" });
  if (values.check && fs.readFileSync(values.check, "utf8") !== table)
    throw Error("Browser evidence changed.");
  const missing = rows.filter((r) => r.state !== "observed");
  console.log(
    JSON.stringify({
      observed: rows.length - missing.length,
      tasks: rows.length,
      missing: missing.map((r) => r.location),
    }),
  );
  if (missing.length) process.exitCode = 1;
}
module.exports = { tasks, tsv };
