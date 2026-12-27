// Supplement direct coverage. Hidden state and scripted actions stay visible
// as such and can never raise the raw count of trusted control gestures.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { parseArgs } = require("node:util");
const { parse } = require("@babel/parser");
const traverse = require("@babel/traverse").default;
const { inspect, reconcile, writeNew, check } = require("./control-coverage.cjs");
const { engine } = require("./control-receipt.cjs");
const root = path.resolve(__dirname, "../..");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const id = (file, node) => file + ":" + node.loc.start.line + ":" + (node.loc.start.column + 1);

function catalog(index) {
  const sites = new Map(index.sites.map((s) => [s.id, s]));
  const list = [];
  function add(kind, key, owner) {
    list.push({ kind, id: key, owner });
  }
  for (const site of index.sites) {
    if (site.effect === "delegated") add("delegation", site.id, site.owner);
    if (site.id === "index.html:upload") add("chooser", site.id, site.owner);
  }
  for (const file of index.scripts.keys()) {
    if (!file.endsWith("js")) continue;
    const source = fs.readFileSync(path.join(index.root, "gui/web", file), "utf8");
    const tree = parse(source, { sourceType: "module", attachComment: false });
    traverse(tree, {
      "CallExpression|OptionalCallExpression"(p) {
        const { node } = p,
          { callee } = node;
        const site = sites.get(id(file, node));
        const attrs = node.arguments[1];
        const prop = (key) =>
          attrs?.properties?.find((a) => !a.computed && (a.key?.name || a.key?.value) === key);
        // The access result is cleared by events bubbling from the dialog's
        // inputs. A click on the surrounding body cannot establish that.
        if (
          file === "domain.js" &&
          site?.kind === "div" &&
          site.owner === "preview" &&
          ["oninput", "onchange"].every((name) => prop(name)?.value?.name === "clear")
        )
          add("preview reset", site.id, site.owner);
        if (site?.kind === "form") {
          // Only the reviewed layout wrappers suppress submission. A handler
          // change needs review even if the surrounding function kept its name.
          const known =
            (file === "admin.js" && site.owner === "confirmChange") ||
            (file === "data.js" && site.owner === "settings");
          const structural =
            known &&
            site.functions.some(
              ({ start, end }) =>
                /^\(\s*(\w+)\s*\)\s*=>\s*\1\.preventDefault\(\)$/.test(source.slice(start, end)) &&
                /onsubmit\s*[:=]\s*$/.test(source.slice(Math.max(0, start - 24), start)),
            );
          add(structural ? "structural form" : "form", site.id, site.owner);
        }
        if (site?.kind === "a" && prop("download")) add("download", site.id, site.owner);
        if (site?.kind === "input") {
          const type = prop("type")?.value?.value;
          if (type === "file" && prop("hidden")) add("chooser", site.id, site.owner);
          if (type === "hidden") add("mirror", site.id, site.owner);
        }
        if (site?.kind === "link" && prop("rel")?.value?.value === "stylesheet")
          add("stylesheet", site.id, site.owner);
        const context = p.findParent(
          (scope) => scope.isFunction() && (scope.node.id?.name || scope.parent.id?.name),
        );
        const owner = context?.node.id?.name || context?.parent.id?.name || "module";
        if (!callee.computed && callee.property?.name === "click")
          add("scripted click", id(file, node), owner);
        if (!callee.computed && callee.property?.name === "requestSubmit")
          add("requestSubmit", id(file, node), owner);
        if (callee.name === "label" || (callee.name === "el" && node.arguments[0]?.value === "label")) {
          const binding = p.scope.getBinding(callee.name)?.path;
          const imported = binding?.isImportSpecifier() && binding.parent.source.value === "./ui.js";
          const shell =
            file === "app.js" && binding?.isVariableDeclarator() && binding.get("id").isArrayPattern();
          if (imported || shell || file === "ui.js") add("label", id(file, node), owner);
        }
      },
    });
  }
  return list;
}

// The allowlist requires each trigger, target and assertion to belong to a
// specific workflow. The target may be a script-created element invisible
// to browser event delegation. Keep the helper action and visible trigger
// separate. The accepted assertion must execute in this particular worker.
const rules = {
  "access-preview-reset": [
    "domain-controls",
    "domain.js",
    "preview",
    "at",
    "domain.js",
    "preview",
    "preview reset",
    "input",
  ],
  "privacy-json": [
    "privacy-controls",
    "privacy.js",
    "reviewFile",
    "Download JSON",
    "ui.js",
    "downloadFile",
    "download",
  ],
  "architecture-svg": [
    "architecture-layout",
    "architecture-export.mjs",
    "exportDiagram",
    "Download [format]",
    "architecture-export.mjs",
    "exportDiagram",
    "download",
  ],
  "audit-checkpoint": ["audit", "admin.js", "audit", "Save checkpoint", "admin.js", "audit", "download"],
  "api-report": [
    "api-studio",
    "api-studio.js",
    "report",
    "Download report",
    "api-studio.js",
    "report",
    "download",
  ],
  "design-json": ["indirect-controls", "app.js", "module", "Save design", "app.js", "download", "download"],
  "corrections-csv": [
    "field-csv",
    "migrations.js",
    "display",
    "Download CSV template",
    "migrations.js",
    "download",
    "download",
  ],
  "oidc-template": [
    "oidc-provision",
    "oidc-access.js",
    "providerGuide",
    "Download blank template",
    "oidc-access.js",
    "providerGuide",
    "download",
  ],
  "record-file": [
    "operation-attachments",
    "operations.js",
    "showAttachments",
    "Download attachment",
    "operations.js",
    "saveVerified",
    "download",
  ],
  "approval-request": [
    "operations-approval",
    "operations.js",
    "popup",
    "[verb]",
    "operations.js",
    "requestApproval",
    "download",
  ],
  "report-csv": [
    "admin-reports",
    "report-designer.js",
    "run",
    "Export report",
    "report-designer.js",
    "start",
    "download",
  ],
  "scenario-json": [
    "scenario-traces",
    "workflow-editor.js",
    "results",
    "Export results",
    "workflow-editor.js",
    "results",
    "download",
  ],
  "project-zip": [
    "workspace-generate-copy",
    "workspace-operations.js",
    "runMenu",
    "Download ZIP",
    "workspace-operations.js",
    "download",
    "download",
  ],
  "environment-enter": [
    "database-action-controls",
    "data.js",
    "groupFields",
    "input",
    "data.js",
    "settings",
    "structural form",
    "keydown",
  ],
  "review-enter": [
    "admin-tenant-actions",
    "admin.js",
    "confirmChange",
    "[cancelText]",
    "admin.js",
    "confirmChange",
    "structural form",
  ],
  "link-mirror": [
    "indirect-controls",
    "schema.js",
    "linkRequirements",
    "Link requirements",
    "schema.js",
    "linkRequirements",
    "mirror",
  ],
  "edit-submit": [
    "indirect-controls",
    "schema.js",
    "fieldDialog",
    "Edit field",
    "schema.js",
    "fieldDialog",
    "requestSubmit",
  ],
  "workspace-style": [
    "indirect-controls",
    "go-workspace.js",
    "goWorkspace",
    "Refresh workspace",
    "go-workspace.js",
    "module",
    "stylesheet",
  ],
};

function guard(ok) {
  if (!ok) throw Error("Unrecognized or stale indirect evidence.");
}

// Narrow confirmations share Cancel with the wide review. Require the enabled
// wrapper and trusted trigger to share the caller path of the form renderer.
// Field helpers can add extra frames between the input and that caller.
function observedForm(sites, worker, form, trigger, kind) {
  const primary = new Set(sites.filter((s) => s.primary).map((s) => s.id));
  const owner = (stack) => stack.find((frame) => primary.has(frame));
  const enabled = worker.bindings.filter((b) => b.state === "enabled");
  const triggers = new Set(enabled.filter((b) => owner(b.stack) === trigger).map((b) => b.stack.join()));
  return enabled.some(({ stack }) => {
    if (owner(stack) !== form) return false;
    const callers = stack.slice(stack.indexOf(form) + 1);
    if (!callers.length) return false;
    return worker.events.some(
      (e) =>
        e.kind === kind &&
        e.trusted &&
        !e.disabled &&
        triggers.has(e.stack.join()) &&
        e.stack.slice(-callers.length).join() === callers.join(),
    );
  });
}

function checked(index, worker, receipt, inventory) {
  if (receipt === undefined) return [];
  guard(receipt && Object.keys(receipt).sort().join() === "engine,proofs,version,worker");
  guard(
    receipt.version === 1 &&
      receipt.worker === sha(JSON.stringify(worker)) &&
      receipt.engine === engine(index.root),
  );
  guard(
    Array.isArray(receipt.proofs) &&
      receipt.proofs.length &&
      new Set(receipt.proofs).size === receipt.proofs.length,
  );
  guard(worker.version === 2 && worker.pages > 0 && worker.workerExit === 0 && worker.errors.length === 0);
  const report = reconcile(index, [worker]);
  const all = inventory || catalog(index);
  return receipt.proofs.map((proof) => {
    guard(typeof proof === "string" && Object.hasOwn(rules, proof));
    const [test, source, owner, name, targetFile, targetOwner, kind, event = "click"] = rules[proof];
    guard(worker.test === "tests/browser/" + test + ".cjs");
    const targets = all.filter(
      (s) => s.kind === kind && s.id.startsWith(targetFile + ":") && s.owner === targetOwner,
    );
    guard(targets.length === 1);
    const matches = report.sites.filter(
      (s) =>
        s.primary &&
        s.id.startsWith(source + ":") &&
        s.owner === owner &&
        s.name === name &&
        report.activated.has(s.id) &&
        s.gestures.includes(event),
    );
    guard(matches.length === 1);
    if (kind === "structural form")
      guard(observedForm(report.sites, worker, targets[0].id, matches[0].id, event));
    return {
      proof,
      kind,
      test: worker.test,
      trigger: matches[0].id,
      target: targets[0].id,
      worker: receipt.worker,
    };
  });
}

function read(directory) {
  const entries = fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith(".json"));
  const sidecars = new Map();
  const folder = path.join(directory, "indirect");
  if (fs.existsSync(folder)) {
    guard(fs.lstatSync(folder).isDirectory());
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      guard(entry.isFile() && entry.name.endsWith(".json"));
      sidecars.set(entry.name, JSON.parse(fs.readFileSync(path.join(folder, entry.name), "utf8")));
    }
  }
  const pairs = entries.map((entry) => {
    const receipt = sidecars.get(entry.name);
    sidecars.delete(entry.name);
    return { worker: JSON.parse(fs.readFileSync(path.join(directory, entry.name), "utf8")), receipt };
  });
  guard(!sidecars.size);
  return pairs;
}

function render(index, pairs) {
  const direct = reconcile(
    index,
    pairs.map((p) => p.worker),
  );
  const all = catalog(index);
  const matches = pairs.flatMap((p) => checked(index, p.worker, p.receipt, all));
  const count = (rows) => {
    const groups = new Map();
    for (const row of rows) {
      if (!groups.has(row.kind)) groups.set(row.kind, new Set());
      groups.get(row.kind).add(row.target || row.id);
    }
    return Object.fromEntries([...groups].map(([kind, members]) => [kind, members.size]));
  };
  const table = (header, rows) => [header, ...rows.map((r) => r.join("\t")).sort()].join("\n") + "\n";
  const summary = {
    signature: index.signature,
    primary: direct.summary.primary,
    direct: direct.summary.observed,
    workers: pairs.length,
    receipts: pairs.filter((p) => p.receipt).length,
    inventory: count(all),
    asserted: count(matches),
  };
  return {
    "summary.json": JSON.stringify(summary, null, 2) + "\n",
    "inventory.tsv": table(
      "site\tkind\towner",
      all.map((s) => [s.id, s.kind, s.owner]),
    ),
    "assertions.tsv": table(
      "target\tkind\ttrusted trigger\tassertion\ttest\tworker digest",
      matches.map((s) => [s.target, s.kind, s.trigger, s.proof, s.test, s.worker]),
    ),
  };
}

if (require.main === module) {
  const { values } = parseArgs({
    options: {
      source: { type: "string", default: root },
      trace: { type: "string", multiple: true, default: [] },
      out: { type: "string" },
      check: { type: "string" },
    },
  });
  if (values.out && values.check) throw Error("Choose one of --out and --check.");
  const result = render(inspect(values.source), values.trace.flatMap(read));
  if (values.out) writeNew(values.out, result);
  if (values.check) check(values.check, result);
  process.stdout.write(result["summary.json"]);
}

module.exports = { catalog, engine, checked, read, render };
