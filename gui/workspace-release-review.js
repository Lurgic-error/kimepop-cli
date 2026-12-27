// This is a local comparison of selected services and prior workspace checks.
// Never start a worker, validate a signature, contact a target or grant a release.
const fs = require("node:fs");
const path = require("node:path");
const settings = require("./settings");
const { UserError } = require("../utils/project");
const tasks = ["validate", "build", "tests", "integration"];

function latestChecks(journal, scope) {
  const records = new Map(scope.selection.map((name) => [name, new Map()]));
  // Keep the same 20-run window as Recent runs. A newer unconfirmed attempt
  // must not fall through to an earlier success for the same service and task.
  for (const item of journal.recent()) {
    if (!tasks.includes(item.task) || !["development", "testing"].includes(item.environment)) continue;
    const run = journal.get(item.id);
    if (run.revision !== scope.revision || run.selectionScope !== scope.selectionScope) continue;
    const included = new Set(run.selection);
    for (const step of run.steps) {
      const service = records.get(step.name);
      if (!service || !included.has(step.name) || service.has(run.task)) continue;
      service.set(run.task, { run, step });
    }
  }
  return records;
}

// Read only the retained receipt for this source folder. The ordinary live
// operations context can start configured workers, so do not initialize it.
function registry(directory) {
  try {
    const file = path.join(directory, "operations.json");
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > 4 << 20) return;
    if (process.platform !== "win32" && (info.uid !== process.getuid() || info.mode & 0o077)) return;
    const data = settings.readJSON(file);
    if (Array.isArray(data?.runs)) return data;
  } catch {
    // A broken or rotated service log can never confirm an earlier result.
  }
}

function check(entry, data, folder, revision) {
  const { run, step } = entry;
  const summary = { task: run.task, environment: run.environment, state: "Unconfirmed" };
  const id = step.receipt;
  if (!id || data?.runFolders?.[id] !== folder) return summary;
  const receipts = data.runs.filter((r) => r?.id === id);
  const child = receipts[0];
  if (
    receipts.length !== 1 ||
    step.operation !== run.task ||
    child.kind !== (run.task === "validate" ? "doctor" : run.task) ||
    child.revision !== revision ||
    child.status !== step.state ||
    !["Passed", "Failed", "Cancelled"].includes(step.state)
  )
    return summary;
  const times = [run.started, step.started, child.started, child.finished, step.finished, run.finished];
  if (
    times.some(
      (time, i) => !Number.isSafeInteger(time) || time < 1 || time > Date.now() || time < times[i - 1],
    )
  )
    return summary;
  return { ...summary, state: step.state, at: step.finished };
}

function describe(owners, view, scope, journal, required, profile) {
  const services = new Map(view.services.map((s) => [s.name, s]));
  const selected = new Set(scope.selection);
  const closure = new Set(selected);
  for (const name of closure) for (const dependency of required.get(name)) closure.add(dependency);
  const outside = [...closure].filter((name) => !selected.has(name));
  const local = latestChecks(journal, scope);
  const rows = [];
  const bindings = [];
  for (const [name, { app, dir, revision }] of owners) {
    app.assertSelection();
    const stateDir = app.console.directory();
    let saved, isolated;
    try {
      const config = settings({ root: dir, stateDir, read: app.read });
      saved = config.snapshot();
      isolated = config.env().KIMEPOP_TENANT_MODE === "isolated";
    } catch {
      throw new UserError("Check the saved configuration for " + name + " before reviewing this selection.");
    }
    if (saved.binding || isolated) throw new UserError("Use the dedicated tenant console for " + name + ".");
    const entries = local.get(name);
    const checks = [];
    bindings.push([name, revision, saved.revision]);
    if (entries.size) {
      const info = fs.lstatSync(dir, { bigint: true });
      // Match the service's runFolders binding, including an identical copy
      // placed at the same pathname.
      const folder = settings.digest([dir, String(info.dev), String(info.ino), String(info.birthtimeNs)]);
      const data = registry(stateDir);
      for (const task of tasks) {
        const entry = entries.get(task);
        if (!entry) continue;
        bindings.push([entry.run.id, entry.step.receipt]);
        checks.push(check(entry, data, folder, revision));
      }
    }
    rows.push({ name, runtime: services.get(name).runtime, checks });
  }
  const saved =
    profile.id &&
    profile.selection.length === selected.size &&
    profile.selection.every((name) => selected.has(name));
  const report = { ...scope, profile: saved ? "saved" : "unsaved", outside, rows };
  return { report, signature: settings.digest([report, bindings]) };
}

module.exports = { describe };
