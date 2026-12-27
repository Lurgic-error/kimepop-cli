// Interpret existing private observations without changing the raw gesture report.
// A keydown may be Escape. For buttons and links, require the resulting trusted
// click. Form fields and native file pickers need a value event. Structural
// targets rely on the reviewed assertions in control-indirect.cjs.
const path = require("node:path");
const { parseArgs } = require("node:util");
const { inspect, reconcile, writeNew, check } = require("./control-coverage.cjs");
const { catalog, checked, read } = require("./control-indirect.cjs");

const indirectOnly = new Set(["structural form", "download", "mirror", "stylesheet", "preview reset"]);

function activation(site, kind, role) {
  if (role === "chooser") return ["input", "change"].includes(kind) ? "file selection" : "";
  if (indirectOnly.has(role)) return "";
  if (site.kind === "form") return kind === "submit" ? kind : "";
  if (["input", "textarea", "checkbox", "select"].includes(site.kind)) {
    if (["input", "change"].includes(kind)) return kind;
    if (kind === "click" && /(?:^| \| )readonly ""(?:$| \| )/.test(site.gates)) return "inspect fixed value";
    return "";
  }
  return kind === "click" ? kind : "";
}

function report(index, pairs) {
  // The same reader checks signatures, test bytes, live dependencies, syntax
  // and exit status before any observations are eligible.
  const raw = reconcile(
    index,
    pairs.map((p) => p.worker),
  );
  const inventory = catalog(index);
  const special = new Map(
    inventory
      .filter((r) => r.kind === "chooser" || indirectOnly.has(r.kind))
      .map((r) => [r.id, r.kind]),
  );
  const sites = new Map(raw.sites.filter((s) => s.primary).map((s) => [s.id, s]));
  const match = ({ stack }) => stack.find((id) => sites.has(id));
  const direct = new Map();
  const indirect = new Map();
  const record = (map, id, action, test) => {
    if (!map.has(id)) map.set(id, { actions: new Set(), tests: new Set() });
    const entry = map.get(id);
    entry.actions.add(action);
    entry.tests.add(test);
  };
  for (const [i, { worker, receipt }] of pairs.entries()) {
    const proofs = checked(index, worker, receipt, inventory);
    if (!raw.workers[i].included || worker.version !== 2 || !worker.pages) continue;
    const enabled = new Set();
    for (const b of worker.bindings) {
      const id = match(b);
      // Shared helpers can be enabled in one view and hidden in another.
      // A hidden file input may be opened by its visible label or button.
      if (b.state === "enabled" || (b.state === "hidden" && special.get(id) === "chooser"))
        enabled.add(JSON.stringify(b.stack));
    }
    for (const event of worker.events) {
      const id = match(event);
      if (!id || !event.trusted || event.disabled || !enabled.has(JSON.stringify(event.stack))) continue;
      const action = activation(sites.get(id), event.kind, special.get(id));
      if (action) record(direct, id, action, worker.test);
    }
    for (const p of proofs) if (sites.has(p.target)) record(indirect, p.target, p.proof, p.test);
  }
  const counts = { primary: sites.size, direct: 0, indirect: 0, pending: 0 };
  const rows = [];
  for (const [id, site] of sites) {
    const method = direct.has(id) ? "direct" : indirect.has(id) ? "indirect" : "pending";
    counts[method]++;
    const seen = direct.get(id) || indirect.get(id);
    rows.push({
      site: id,
      kind: site.kind,
      method,
      result: seen ? [...seen.actions].sort().join(", ") : "pending",
      tests: seen ? [...seen.tests].sort().join(", ") : "—",
    });
  }
  return {
    signature: index.signature,
    counts,
    routes: raw.summary.routes,
    observedRoutes: raw.summary.observedRoutes,
    declared: raw.summary.declared,
    rows,
  };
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
  if (values.out && values.check) throw Error("Choose --out or --check.");
  const { rows, ...details } = report(inspect(values.source), values.trace.flatMap(read));
  const files = {
    "summary.json": JSON.stringify(details, null, 2) + "\n",
    "activation.tsv":
      [
        "site\tkind\tmethod\tresult\tworker files",
        ...rows.map((r) => [r.site, r.kind, r.method, r.result, r.tests].join("\t")).sort(),
      ].join("\n") + "\n",
  };
  if (values.out) writeNew(values.out, files);
  if (values.check) check(values.check, files);
  process.stdout.write(files["summary.json"]);
}
module.exports = { report };
