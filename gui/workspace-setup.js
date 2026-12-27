// Read-only development checks. Never open a database, run service code or
// start an operations worker merely to display the selected owners.
const fs = require("node:fs");
const path = require("node:path");
const settings = require("./settings");
const packages = require("./project-packages");
const { UserError } = require("../utils/project");

function localSettings(env, service, root, bindFile) {
  const local = (value) => !value || /^(?:dev|development|local|test|testing)$/i.test(value);
  const launch =
    local(env.APP_ENV) && local(env.NODE_ENV) && env.KIMEPOP_TENANT_MODE !== "isolated" ? "local" : "blocked";
  if (env.DB_DRIVER && env.DB_DRIVER !== service.database) return { launch, location: "driver" };
  const uri = service.database === "mongodb" && service.runtime === "node" ? env.MONGO_URI : env.DATABASE_URL;
  if (!uri) return { launch, location: "missing" };
  try {
    const target = require("./database").details(service.database, uri, root, service.runtime);
    if (service.database === "sqlite") {
      if (path.dirname(target.file) !== root) return { launch, location: "outside" };
      const info = fs.lstatSync(target.file, { throwIfNoEntry: false, bigint: true });
      // A restore can swap the database while retaining the same profile,
      // source and file name. Keep its identity out of the display row.
      if (info?.isFile()) bindFile?.([String(info.dev), String(info.ino), String(info.birthtimeNs)]);
      return { launch, location: !info ? "new" : info.isFile() ? "file" : "invalid" };
    }
    return {
      launch,
      location: ["localhost", "127.0.0.1", "::1", "[::1]"].includes(target.host) ? "loopback" : "outside",
    };
  } catch {
    return { launch, location: "invalid" };
  }
}

// Use only the newest matching Development step in the same 20 receipts
// shown in Recent runs. Older name-only evidence cannot identify this owner.
function builds(journal, scope) {
  const records = new Map();
  for (const item of journal.recent()) {
    if (item.task !== "build" || item.environment !== "development") continue;
    const run = journal.get(item.id);
    if (run.revision !== scope.revision || run.selectionScope !== scope.selectionScope) continue;
    for (const step of run.steps) {
      if (step.operation !== "build" || !run.selection.includes(step.name) || records.has(step.name))
        continue;
      const verified =
        ["Passed", "Failed"].includes(step.state) &&
        step.receipt &&
        Number.isSafeInteger(step.finished) &&
        step.finished >= run.started &&
        step.finished <= Date.now();
      records.set(step.name, verified ? { state: step.state, at: step.finished } : undefined);
    }
  }
  return records;
}

function describe(owners, view, scope, journal, dependencies) {
  const services = new Map(view.services.map((s) => [s.name, s]));
  const history = builds(journal, scope);
  const rows = [],
    privateBindings = [];
  for (const [name, { app, dir, revision }] of owners) {
    app.assertSelection();
    const source = app.read();
    if (source.revision !== revision) throw new UserError("The service changed. Review local setup again.");
    const { database, runtime } = services.get(name);
    const ctx = { root: dir, stateDir: app.console.directory(), read: () => source };
    const config = settings(ctx);
    let saved, env;
    try {
      saved = config.snapshot();
      env = config.env();
    } catch {
      throw new UserError("Check the saved configuration for " + name + " before reviewing local setup.");
    }
    if (saved.binding || env.KIMEPOP_TENANT_MODE === "isolated")
      throw new UserError("Use the dedicated tenant console for " + name + ".");
    const service = app.console.managedServer(revision);
    const row = {
      name,
      runtime,
      database,
      configuration: saved.overrides.length ? "overrides" : "inherited",
      profile: saved.active ? "saved" : "project",
      ...localSettings(env, services.get(name), dir, (identity) => privateBindings.push([name, identity])),
      server: ["Stopped", "Running"].includes(service.status) ? service.status : "Busy",
    };
    if (runtime === "node") row.packages = packages.inspect(ctx, source.design)?.status || "manual";
    else if (history.get(name)) row.build = history.get(name);
    rows.push(row);
    privateBindings.push([
      name,
      revision,
      saved.revision,
      env.APP_ENV,
      env.NODE_ENV,
      env.DB_DRIVER,
      service.status,
      service.port,
      service.changed,
    ]);
  }
  const report = {
    ...scope,
    rows,
    additions: dependencies.additions.map((s) => s.name),
    blockers: dependencies.blockers,
  };
  // Settings revisions and listener metadata remain on the host. Only an
  // opaque per-review ID and the allowlisted report cross to the browser.
  return { report, signature: settings.digest([report, dependencies.snapshot, privateBindings]) };
}

module.exports = { describe, localSettings };
