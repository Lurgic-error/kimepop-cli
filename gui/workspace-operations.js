// Project-wide operations coordinate existing trusted child sessions. No
// request supplies a working directory, command, endpoint, credential or PID.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual: same } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const { UserError } = require("../utils/project");
const { digest, readJSON, writeJSON } = require("./settings");
const live = new Map();
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const local = new Set(["start", "stop", "restart", "health"]);
const tasks = new Set(["validate", "build", "tests", "integration", "export", ...local]);
const environments = ["development", "testing", "staging", "production"];
const portable = require("./workspace-export");
const setup = require("./workspace-setup");
const fail = (message) => {
  throw new UserError(message);
};
// Only fixed, non-sensitive reasons enter the public batch receipt.
class TargetChanged extends Error {}
function instance(server) {
  if (server.status === "Stopped") return { status: "Stopped" };
  if (server.status !== "Running" || !instant(server.started))
    throw new TargetChanged("The server changed. Check its current status and review the operation again.");
  return { status: "Running", started: server.started, revision: server.revision, origin: server.origin };
}
function exact(input, fields) {
  if (!same(Object.keys(input).sort(), ("action verb " + fields).trim().split(" ").sort()))
    fail("Choose a workspace operation and review its exact scope.");
}
function validID(id) {
  if (typeof id !== "string" || !idPattern.test(id)) fail("Choose the original workspace receipt.");
  return id;
}
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const instant = (value) => count(value) && value > 0 && value <= 8640000000000000;
function testEvidence(run) {
  if (!["integration", "tests"].includes(run.kind)) return {};
  const keys = ["passed", "failed", "skipped", "todo"];
  if (!keys.every((key) => count(run.counts?.[key]))) return {};
  const counts = Object.fromEntries(keys.map((key) => [key, run.counts[key]]));
  const links = (run.bindingTests === "Passed" && counts.passed) ||
    (["Failed", "Not run"].includes(run.bindingTests) && run.status === "Failed");
  const { suiteTotal, suiteFailures } = run;
  if (!count(suiteTotal) || !count(suiteFailures) || suiteFailures > suiteTotal) return { counts };
  return { counts, suiteTotal, suiteFailures, ...(links ? { bindingTests: run.bindingTests } : {}) };
}
function operationEvidence(run, check) {
  const details = testEvidence(run);
  // Preserve only a check observed during this exact step. A later probe or a
  // previous server's start must never supply readiness for a historical run.
  if (
    ["start", "health"].includes(run.kind) &&
    instant(check?.at) && check.at >= run.started && check.at <= run.finished &&
    ((run.status === "Failed" && check.state === "failed") ||
      (run.status === "Passed" && ["legacy", "passed"].includes(check.state)))
  )
    details.readiness = { state: check.state, at: check.at };
  return details;
}
function migrationSummary(local, revision) {
  // Receipts describe past attempts on this source. They cannot establish
  // current database state. Never include targets, actor IDs or file paths.
  const summary = { reviewed: 0, pending: 0, unconfirmed: 0, rejected: 0 };
  try {
    for (const entry of local.migrationHistory().list()) {
      if (entry.revision !== revision || entry.kind === "source") continue;
      if (
        !["revision", "rollback", "fields", "numbers"].includes(entry.kind) ||
        !["pending", "complete", "unconfirmed", "rejected"].includes(entry.status) ||
        !Number.isFinite(Date.parse(entry.time))
      ) return { unavailable: true };
      summary.reviewed++;
      if (entry.status !== "complete") summary[entry.status]++;
    }
    return summary;
  } catch {
    return { unavailable: true };
  }
}
function validateSelection(services, selection) {
  const available = new Set(services.map((s) => s.name));
  if (
    !Array.isArray(selection) ||
    !selection.length ||
    selection.length > available.size ||
    new Set(selection).size !== selection.length ||
    !selection.every((name) => available.has(name))
  )
    fail("Select each service once from this workspace.");
}
// Service folders can be replaced by a byte-identical checkout. The source
// revision alone cannot identify the local targets of a saved selection.
function selectionTargets(root, view) {
  const services = path.join(root, "services");
  if (fs.realpathSync(services) !== services) fail("Reopen the original service directory.");
  const byName = new Map(view.architecture?.services.map((s) => [s.name, s]));
  const targets = new Map();
  for (const { name, runtime, database, identity } of view.services) {
    const info = fs.lstatSync(path.join(services, name), { bigint: true });
    if (!info.isDirectory()) fail("Reopen the original service directory.");
    const member = byName.get(name);
    targets.set(name, digest([
      view.architecture?.project.id, member?.id, member?.archived, name, runtime, database, identity,
      String(info.dev), String(info.ino), String(info.birthtimeNs),
    ]));
  }
  return { targets, scope: digest([...targets]) };
}
function dependencies(view) {
  const identity = view.services.find((s) => s.identity)?.name;
  const required = new Map(
    view.services.map((s) => [s.name, new Set(identity && identity !== s.name ? [identity] : [])]),
  );
  for (const { source, target, enabled } of view.architecture?.integrations || []) {
    if (!enabled) continue;
    if (!required.has(source) || !required.has(target) || source === target)
      fail("Check the selected workspace integration owners.");
    required.get(source).add(target);
  }
  return required;
}
// This only proposes a selection. It does not open child projects or reserve
// an operation. The normal plan and commit still bind the actual listeners.
function dependencyReview(view, selection, task) {
  if (!["start", "stop", "restart"].includes(task)) fail("Choose Start, Stop or Restart.");
  validateSelection(view.services, selection);
  const required = dependencies(view);
  const identity = view.services.find((s) => s.identity)?.name;
  const starting = task === "start";
  const links = starting ? required : new Map([...required.keys()].map((name) => [name, new Set()]));
  if (!starting)
    for (const [consumer, needs] of required) for (const name of needs) links.get(name).add(consumer);

  const servers = new Map(view.managed.map((row) => [row.name, row]));
  const observed = new Map();
  const blockers = new Set();
  const state = (name) => {
    const service = servers.get(name);
    const status = service?.status ?? "Stopped";
    // Include satisfied and excluded peers in a read-only recheck. Keep
    // listener metadata out of the returned service descriptions.
    observed.set(name, [status, service?.port, service?.changed]);
    if (status !== "Running" && status !== "Stopped") {
      blockers.add("Wait for " + name + " to finish its current task.");
      return "Busy";
    }
    return status;
  };
  const original = new Set(selection);
  const included = new Set(selection);
  const reasons = new Map();
  // Insertion order gives an iterative walk, even for cycles and long chains.
  for (const name of included) {
    const current = state(name);
    if (task === "restart") {
      if (current === "Stopped") blockers.add("Start " + name + " first, or choose a running service.");
      for (const owner of required.get(name))
        if (state(owner) === "Stopped") blockers.add("Start " + owner + " before restarting " + name + ".");
    }
    for (const other of links.get(name)) {
      if (original.has(other) || state(other) !== (starting ? "Stopped" : "Running")) continue;
      included.add(other);
      if (!reasons.has(other)) reasons.set(other, []);
      reasons.get(other).push({ name, identity: (starting ? other : name) === identity });
    }
  }
  if (task !== "stop")
    for (const consumer of included)
      for (const owner of required.get(consumer))
        if (servers.get(owner)?.changed && (starting || !included.has(owner)))
          blockers.add("Restart " + owner + " to use its current source before starting dependent services.");
  if (!blockers.size) {
    try {
      sequence(view, [...included], task, view.managed);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      blockers.add(error.message);
    }
  }
  const additions = [];
  for (const { name } of view.services)
    if (reasons.has(name)) additions.push({ name, status: state(name), reasons: reasons.get(name) });
  const snapshot = digest([task, selection, [...observed], additions, [...blockers]]);
  return { task, selection, additions, blockers: [...blockers], snapshot };
}
function localLaunch(owner, service) {
  const { launch, location } = setup.localSettings(owner.app.console.env(), service, owner.dir);
  if (launch !== "local" || !["file", "new", "loopback", "missing"].includes(location))
    fail(
      "Review " +
        service.name +
        " in Environment. Bulk startup requires development settings and a local database.",
    );
}
function sequence(view, selection, task, managed) {
  validateSelection(view.services, selection);
  const active = new Map(managed.map((s) => [s.name, s.status]));
  const selected = new Set(selection);
  const required = dependencies(view);
  const order = view.services.map((s) => s.name).filter((name) => selected.has(name));
  const row = (name, operation) => ({ name, operation, requires: [...required.get(name)] });
  if (!local.has(task)) return order.map((name) => row(name, task));
  const status = (name) => active.get(name) || "Stopped";
  for (const name of order) {
    if (task !== "start" && !(task === "stop" && status(name) === "Stopped") && status(name) !== "Running")
      fail("Start " + name + " first, or choose a running service.");
    if (task === "start" && !["Stopped", "Running"].includes(status(name)))
      fail("Wait for " + name + " to become available.");
  }
  if (task === "health") return order.map((name) => row(name, task));
  const queue = [],
    next = new Map(),
    count = new Map();
  for (const [name, needs] of required) {
    const included = selected.has(name);
    let deps = 0;
    for (const other of needs) {
      if (selected.has(other) && included) {
        if (!next.has(other)) next.set(other, []);
        next.get(other).push(name);
        deps++;
      } else if (included && task !== "stop" && status(other) !== "Running")
        fail("Start " + other + " before " + name + ", or include both services.");
      else if (!included && task !== "start" && selected.has(other) && status(name) !== "Stopped")
        fail(name + " depends on " + other + ". Include the dependent service or stop it first.");
    }
    if (!included) continue;
    count.set(name, deps);
    if (!deps) queue.push(name);
  }
  for (const owner of queue)
    for (const name of next.get(owner) || []) {
      count.set(name, count.get(name) - 1);
      if (count.get(name) === 0) queue.push(name);
    }
  if (queue.length !== selection.length)
    fail("A dependency cycle prevents an ordered start or stop. Review the architecture.");
  const start = queue.map((name) => row(name, "start"));
  const stop = queue
    .slice()
    .reverse()
    .map((name) => row(name, "stop"));
  if (task === "stop")
    return stop.map((s) => (status(s.name) === "Stopped" ? { ...s, skip: "Already stopped" } : s));
  if (task === "restart") return [...stop, ...start];
  return start.map((s) => (status(s.name) === "Running" ? { ...s, skip: "Already running" } : s));
}

// Check only a local bind, never probe another application's network endpoint.
// The managed runner always asks the OS for an available loopback port.
function reserved(port) {
  return new Promise((resolve) => {
    const probe = require("node:net").createServer((socket) => socket.destroy());
    probe.once("error", () => resolve(true));
    probe.listen({ host: "127.0.0.1", port, exclusive: true }, () => probe.close(() => resolve(false)));
  });
}

function journal(root) {
  const info = fs.lstatSync(root, { bigint: true });
  const dir = path.join(
    process.env.KIMEPOP_GUI_HOME || path.join(os.homedir(), ".kimepop", "console"),
    "workspace-" + digest([root, String(info.dev), String(info.ino)]),
  );
  function ensure() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || (process.platform !== "win32" && stat.mode & 0o077))
      fail("Use private storage for workspace receipts.");
  }
  const file = (id) => path.join(dir, validID(id) + ".json");
  const lock = path.join(dir, "active");
  function get(id, optional = false) {
    ensure();
    const saved = readJSON(file(id), null);
    if (!saved && optional) return null;
    if (!saved || saved.id !== id || !tasks.has(saved.task) || !Array.isArray(saved.steps))
      fail("No matching receipt in this workspace.");
    if (saved.task === "export" && saved.artifact && !portable.current(saved.artifact))
      saved.requiresNewExport = true;
    if (saved.state === "Running" && live.get(dir)?.id !== id) {
      let running = false;
      try {
        const active = readJSON(lock, null);
        if (
          active?.id === id &&
          Number.isSafeInteger(active.pid) &&
          active.pid > 1 &&
          active.pid !== process.pid
        )
          running = process.kill(active.pid, 0);
      } catch {
        /* A missing host cannot confirm an interrupted operation. */
      }
      if (!running) {
        saved.state = "Outcome unknown";
        for (const step of saved.steps) if (step.state === "Running") step.state = "Outcome unknown";
      }
    }
    return saved;
  }
  function recent() {
    ensure();
    // Bound reads to the 20 recent receipt files. Reconciling an older
    // attempt changes the file time, not the order of the runs in that
    // window. The roster and both setup summaries must agree on this order.
    const time = (entry) => instant(entry.started) ? entry.started : Number.MAX_SAFE_INTEGER;
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json") && idPattern.test(f.slice(0, -5)))
      .map((f) => ({ id: f.slice(0, -5), time: fs.lstatSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.time - a.time)
      .slice(0, 20)
      .map(({ id }) => {
        const { state, task, environment, started, finished, selection } = get(id);
        return { id, state, task, environment, started, finished, selection };
      })
      .sort((a, b) => time(b) - time(a));
  }
  function begin(run) {
    ensure();
    if (live.has(dir)) fail("A workspace run is in progress. Check its status.");
    try {
      fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, id: run.id }), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
    } catch {
      fail("A workspace operation is active or unresolved. Check the previous receipt.");
    }
    try {
      fs.writeFileSync(file(run.id), JSON.stringify(run), { flag: "wx", mode: 0o600, flush: true });
      live.set(dir, run);
    } catch {
      fs.unlinkSync(lock);
      fail("Could not reserve a private receipt. No operation started.");
    }
  }
  function save(run) {
    ensure();
    if (live.get(dir) !== run || readJSON(lock, null)?.id !== run.id)
      fail("Check the workspace operation receipt.");
    writeJSON(file(run.id), run);
  }
  function end(run) {
    if (live.get(dir) !== run) return;
    live.delete(dir);
    if (readJSON(lock, null)?.id === run.id) fs.unlinkSync(lock);
  }
  function recover(prior, next) {
    const current = get(prior.id);
    if (live.has(dir) || !same(prior, current) || current.state !== "Outcome unknown") return current;
    const active = readJSON(lock, null);
    if (active && active.id !== prior.id) return current;
    // Never touch a live console's lock. Recheck the interrupted receipt
    // after member lookups, then checkpoint the proven result first.
    if (active && active.pid !== process.pid) {
      try {
        process.kill(active.pid, 0);
        return current;
      } catch (error) {
        if (error.code !== "ESRCH") return current;
      }
    }
    writeJSON(file(prior.id), next);
    if (active && same(active, readJSON(lock, null))) fs.unlinkSync(lock);
    return next;
  }
  const artifact = (id) => path.join(dir, validID(id) + ".zip");
  function download(id) {
    const run = get(id);
    const file = artifact(id);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (
      run.task !== "export" ||
      run.state !== "Passed" ||
      !portable.current(run.artifact) ||
      run.dismissed ||
      !stat?.isFile() ||
      stat.nlink !== 1 ||
      stat.size !== run.artifact.bytes
    )
      fail("Choose a completed, available workspace export.");
    const bytes = fs.readFileSync(file);
    if (portable.sha(bytes) !== run.artifact.sha256) fail("The export has changed. Prepare a new copy.");
    return bytes;
  }
  function dismiss(id) {
    const run = get(id);
    if (run.state !== "Passed" || !run.artifact) fail("Choose a completed export.");
    if (!run.dismissed) {
      writeJSON(file(id), { ...run, dismissed: true });
      fs.rmSync(artifact(id), { force: true });
    }
    return get(id);
  }
  function cancel(id) {
    const run = live.get(dir);
    if (!run || run.id !== id || run.state !== "Running") return get(id);
    run.cancelled = true;
    save(run);
    return run;
  }
  const choices = path.join(dir, "selections.json");
  function profiles({ targets, scope }) {
    ensure();
    const saved = readJSON(choices, {});
    const entries = environments.map((environment) => {
      const entry = saved[environment];
      const selection = [], review = [];
      if (entry) {
        validID(entry.id);
        if (!Array.isArray(entry.selection) || new Set(entry.selection).size !== entry.selection.length ||
            !entry.selection.every((name) => typeof name === "string" && /^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(name)))
          fail("Check the saved environment selections before continuing.");
        const bound = Array.isArray(entry.targets) && entry.targets.length === entry.selection.length;
        // Older name-only selections remain stored for review. A read must
        // never silently bind them to the service currently at that path.
        entry.selection.forEach((name, i) => {
          if (bound && targets.has(name) && targets.get(name) === entry.targets[i]) selection.push(name);
          else review.push(name);
        });
      }
      return [
        environment,
        {
          selection,
          version: digest([environment, entry || null, scope]),
          ...(entry && { id: entry.id, removed: review.length }),
          ...(review.length && { review }),
        },
      ];
    });
    return Object.fromEntries(entries);
  }
  function profile(d, view) {
    validID(d.id);
    if (!environments.includes(d.environment) || d.confirmed !== true)
      fail("Review the environment and confirm the named services.");
    validateSelection(view.services, d.selection);
    ensure();
    const guard = choices + ".lock";
    try {
      fs.writeFileSync(guard, d.id, { flag: "wx", mode: 0o600 });
    } catch {
      fail("Check the active workspace preferences update.");
    }
    try {
      const references = selectionTargets(root, view);
      const current = profiles(references)[d.environment];
      if (current.id === d.id && !current.removed && same(current.selection, d.selection)) return current;
      if (current.id === d.id || current.version !== d.version)
        fail("The selection changed. Reload this environment and review the services again.");
      const saved = readJSON(choices, {});
      saved[d.environment] = { id: d.id, selection: d.selection,
        targets: d.selection.map((name) => references.targets.get(name)) };
      writeJSON(choices, saved);
      return profiles(references)[d.environment];
    } finally {
      fs.unlinkSync(guard);
    }
  }
  return {
    get,
    recent,
    begin,
    save,
    end,
    recover,
    artifact,
    download,
    dismiss,
    cancel,
    profiles,
    profile,
    active: () => live.has(dir),
  };
}

module.exports = function operations({ root, inspect, read, checkTargets, sourcePreview }) {
  let pending,
    setupReview,
    releaseReview,
    closed = false,
    store,
    exporting;
  const log = () => (store ??= journal(root));
  const matches = (reference, view) => reference.revision === view.revision &&
    (reference.selectionScope === undefined || reference.selectionScope === selectionTargets(root, view).scope);
  function scope(d, open) {
    const snapshot = inspect({ list: true });
    const { view, sources } = snapshot;
    if (!matches(d, view)) fail("The workspace changed. Reload it and review the exact services.");
    if (view.drift || view.architectureDrift) fail("Reconcile the workspace and service architecture first.");
    validateSelection(view.services, d.selection);
    const owners = new Map();
    for (const name of d.selection) {
      const { dir, snap } = sources.get(name);
      const app = open(dir);
      if (app.deployment || app.isWorkspace || app.read().revision !== snap.revision)
        fail("Reopen the selected local service from this workspace.");
      owners.set(name, { app, dir, revision: snap.revision });
    }
    return { view, owners, check: () => checkTargets(snapshot) };
  }
  function server(owner) {
    owner.app.assertSelection();
    return owner.app.console.managedServer(owner.revision);
  }
  async function preflight(d, open, checkPorts) {
    if (
      !tasks.has(d.task) ||
      !["development", "testing"].includes(d.environment) ||
      (local.has(d.task) && d.environment !== "development")
    )
      fail("Choose a local task and environment. Local servers run in development only.");
    const scopeOf = (view) => {
      const { scope } = selectionTargets(root, view);
      if (d.selectionScope !== undefined && d.selectionScope !== scope)
        fail("The workspace changed. Reload before choosing these services again.");
      return scope;
    };
    if (d.task === "export") {
      const snapshot = inspect({ list: true });
      validateSelection(snapshot.view.services, d.selection);
      return { selectionScope: scopeOf(snapshot.view), ...portable.prepare(root, snapshot, d) };
    }
    const { view, owners, check } = scope(d, open);
    const selectionScope = scopeOf(view);
    const bindings = new Map();
    const services = new Map(view.services.map((s) => [s.name, s]));
    const contracts = new Map();
    if (["tests", "integration"].includes(d.task)) {
      for (const link of view.architecture?.integrations || []) {
        for (const name of [link.source, link.target]) {
          if (!contracts.has(name)) contracts.set(name, []);
          contracts.get(name).push(link);
        }
      }
    }
    for (const [name, owner] of owners) {
      const state = server(owner);
      if (!["Stopped", "Running"].includes(state.status)) fail("Wait for the active service task.");
      const config = await owner.app.console.handle("settings", { action: "read" });
      if (config.binding) fail("Use the dedicated tenant console for this service.");
      owner.service = services.get(name);
      if (["tests", "integration"].includes(d.task)) {
        const expected = view.architecture && { version: 1, service: name, integrations: contracts.get(name) || [] };
        owner.checkLinks = require("./operation-tests").hasBindings(owner.dir, owner.service.runtime === "go", expected);
      }
      if (["start", "restart"].includes(d.task)) localLaunch(owner, owner.service);
      const binding = { revision: owner.revision, settings: config.revision, state };
      if (local.has(d.task)) {
        // A port can be reused. Bind the reviewed launch as well, keeping
        // listener identity in memory and out of the receipt and UI.
        const active = state.status === "Stopped" ? state :
          (await owner.app.console.handle("operations", { action: "status" })).server;
        if (active.status !== state.status) fail("Review the current local servers again.");
        binding.instance = instance(active);
      }
      bindings.set(name, binding);
    }
    const managed = read().managed;
    const steps = sequence(view, d.selection, d.task, managed);
    for (const step of steps) if (owners.get(step.name).checkLinks) step.checkLinks = true;
    const peers = new Map(managed.map((s) => [s.name, s]));
    if (["restart", "stop"].includes(d.task))
      for (const [consumer, required] of dependencies(view))
        for (const name of required)
          if (owners.has(name)) (owners.get(name).consumers ??= []).push(consumer);
    for (const s of steps)
      if (s.operation === "start" && !s.skip) {
        s.portMode = "automatic";
        s.configuredPort = services.get(s.name).port;
        if (checkPorts) s.portBusy = await reserved(s.configuredPort);
      }
    return { owners, bindings, steps, check, peers, selectionScope };
  }
  async function plan(d, open) {
    exact(d, "task selection environment revision" + (Object.hasOwn(d, "selectionScope") ? " selectionScope" : ""));
    const { bindings, steps, selectionScope } = await preflight(d, open, true);
    const review = {
      id: randomUUID(),
      state: "Review",
      task: d.task,
      revision: d.revision,
      environment: d.environment,
      selection: d.selection,
      selectionScope,
      steps,
      expires: Date.now() + 5 * 60 * 1000,
    };
    pending = { review, bindings };
    return review;
  }
  async function perform(step, context, run) {
    const { owners, bindings, check, peers } = context;
    const owner = owners.get(step.name);
    const binding = bindings.get(step.name);
    owner.app.assertSelection();
    const settings = await owner.app.console.handle("settings", { action: "read" });
    if (
      owner.app.read().revision !== owner.revision ||
      settings.binding || settings.revision !== binding.settings
    )
      throw new TargetChanged("The source or settings changed. Review the service again.");
    const action = ["start", "stop"].includes(step.operation) ? step.operation : "run";
    const task = step.operation === "validate" ? "doctor" : step.operation;
    const request = (d) => owner.app.console.handle("operations", d);
    const status = await request({ action: "status" });
    let managed;
    try {
      managed = check();
    } catch {
      throw new TargetChanged("The workspace changed. Refresh the project and review the remaining services.");
    }
    if (binding.instance && !same(binding.instance, instance(status.server)))
      throw new TargetChanged("The server changed. Check its current status and review the operation again.");
    if (step.operation === "start") {
      localLaunch(owner, owner.service);
      for (const name of step.requires) {
        const current = managed(name);
        if (current.status !== "Running" || current.changed || current.port !== peers.get(name)?.port)
          throw new TargetChanged("A required server changed. Check the service dependencies before starting.");
      }
    }
    if (step.operation === "stop" && owner.consumers?.some((name) => managed(name).status !== "Stopped"))
      throw new TargetChanged("A dependent service is active. Review the shutdown order before stopping.");
    if (step.skip) {
      step.reason = step.skip;
      return "Skipped";
    }
    if (status.otherHost || status.runs.some((r) => r.status === "Running"))
      fail("Wait for this service's active task or review the other console.");
    const { id } = await request({ action: "reserveOperation", operation: action });
    step.receipt = id;
    log().save(run);
    try {
      await request({
        action,
        id,
        revision: owner.revision,
        version: status.version,
        prepared: true,
        confirmed: true,
        ...(action === "run" && { task }),
      });
    } catch {
      // The committed receipt, not the transport outcome, decides whether a
      // command was received. Never submit a command a second time.
    }
    while (!closed) {
      const info = await request({ action: "lookup", id });
      if (info.state === "rejected") {
        step.reason = "The service rejected the request before starting.";
        return "Failed";
      }
      if (info.state === "unreceived") {
        await request({ action: "cancelUnreceived", id, confirmed: true });
        step.reason = "The service did not receive this command.";
        return "Cancelled";
      }
      if (!info.run || info.run.id !== id) return "Outcome unknown";
      if (info.run.status !== "Running") {
        const managed = server(owner);
        if (managed.port) step.port = managed.port;
        Object.assign(step, operationEvidence(info.run, managed.readiness));
        if (info.run.status === "Passed" && ["stop", "start"].includes(step.operation)) {
          peers.set(step.name, managed);
          if (step.operation === "stop") binding.instance = { status: "Stopped" };
        }
        return ["Failed", "Passed", "Cancelled"].includes(info.run.status)
          ? info.run.status
          : "Outcome unknown";
      }
      await delay(250);
    }
    return "Outcome unknown";
  }
  async function execute(run, context) {
    let changed = false;
    try {
      for (const step of run.steps) {
        if (
          closed ||
          changed ||
          run.cancelled ||
          run.steps.some((s) => s.state === "Outcome unknown") ||
          (local.has(run.task) && run.task !== "health" && run.steps.some((s) => s.state === "Failed"))
        ) {
          step.state = "Skipped";
          step.reason = "Stopped before this step";
          continue;
        }
        step.state = "Running";
        step.started = Date.now();
        log().save(run);
        try {
          step.state = await perform(step, context, run);
        } catch (error) {
          if (error instanceof TargetChanged) {
            changed = true;
            step.reason = error.message;
          }
          step.state = step.receipt ? "Outcome unknown" : "Failed";
        }
        step.finished = Date.now();
        log().save(run);
      }
      run.state =
        closed || run.steps.some((s) => s.state === "Outcome unknown")
          ? "Outcome unknown"
          : run.steps.some((s) => s.state === "Failed")
            ? "Failed"
            : run.cancelled || run.steps.some((s) => s.state === "Cancelled")
              ? "Cancelled"
              : "Passed";
      run.finished = Date.now();
      log().save(run);
    } finally {
      log().end(run);
    }
  }
  async function exportProject(run, owners) {
    const controller = new AbortController();
    exporting = { id: run.id, controller };
    try {
      try {
        const { bytes, artifact } = await portable.assemble(owners, run, controller.signal, () => {
          if (run.cancelled || closed) controller.abort();
          controller.signal.throwIfAborted();
          log().save(run);
        });
        if (run.cancelled || closed) controller.abort();
        controller.signal.throwIfAborted();
        fs.writeFileSync(log().artifact(run.id), bytes, { mode: 0o600, flag: "wx", flush: true });
        run.artifact = artifact;
        run.state = "Passed";
      } catch {
        fs.rmSync(log().artifact(run.id), { force: true });
        run.state = run.cancelled || closed ? "Cancelled" : "Failed";
        for (const step of run.steps)
          if (["Running", "Waiting"].includes(step.state))
            step.state = step.state === "Running" ? run.state : "Skipped";
      }
      run.finished = Date.now();
      log().save(run);
    } finally {
      exporting = null;
      log().end(run);
    }
  }
  async function commit(d, open) {
    exact(d, "id revision selection confirmed");
    validID(d.id);
    if (d.confirmed !== true) fail("Confirm the named services and reviewed action.");
    const saved = log().get(d.id, true);
    const { review, bindings } = pending || {};
    const authority = saved || review;
    if (
      !authority ||
      authority.id !== d.id ||
      authority.revision !== d.revision ||
      !same(authority.selection, d.selection) ||
      (!saved && authority.expires < Date.now())
    )
      fail("Review this exact selection again in the original workspace session.");
    if (saved) return saved;
    const fresh = await preflight(review, open, false);
    if (
      pending?.review !== review ||
      !same(bindings, fresh.bindings) ||
      !same(
        review.steps.map(({ portBusy, ...step }) => step),
        fresh.steps,
      )
    )
      fail("The services or local settings changed. Review the operation again.");
    const run = {
      ...review,
      state: "Running",
      started: Date.now(),
      steps: review.steps.map((step) => ({ ...step, state: "Waiting" })),
    };
    log().begin(run);
    pending = null;
    // A disconnected client never cancels a confirmed local operation.
    const work =
      run.task === "export" ? exportProject(run, fresh.owners) : execute(run, fresh);
    work.catch(() => {
      /* interrupted receipts remain unresolved */
    });
    return run;
  }
  async function reconcile(id, open) {
    const prior = log().get(id);
    if (prior.state !== "Outcome unknown") return prior;
    const next = structuredClone(prior);
    try {
      // A file is only released by a completed receipt. Missing completion
      // proof means that an interrupted export cannot be downloaded.
      if (prior.task === "export") {
        next.state = "Cancelled";
        for (const step of next.steps) if (step.state !== "Passed") step.state = "Cancelled";
      } else {
        const { owners } = scope(prior, open);
        for (const step of next.steps) {
          if (step.state === "Waiting") {
            step.state = "Skipped";
            step.reason = "Host stopped before dispatch";
            next.cancelled = true;
            continue;
          }
          if (step.state !== "Outcome unknown") continue;
          if (!step.receipt) return prior;
          const owner = owners.get(step.name);
          const info = await owner.app.console.handle("operations", {
            action: "lookup",
            id: validID(step.receipt),
          });
          const kind = step.operation === "validate" ? "doctor" : step.operation;
          if (
            info.run?.id !== step.receipt ||
            !owner.app.console.workspaceRunIds().has(step.receipt) ||
            info.run.kind !== kind ||
            info.run.revision !== owner.revision ||
            !["Passed", "Failed", "Cancelled"].includes(info.run.status)
          )
            return prior;
          step.state = info.run.status;
          step.finished = info.run.finished;
          Object.assign(step, testEvidence(info.run));
        }
        if (!matches(prior, read())) return prior;
        next.state = next.steps.some((s) => s.state === "Failed")
          ? "Failed"
          : next.cancelled || next.steps.some((s) => s.state === "Cancelled")
            ? "Cancelled"
            : "Passed";
      }
      next.reconciled = Date.now();
      next.finished = prior.finished || next.reconciled;
      const result = log().recover(prior, next);
      if (result.task === "export" && result.state === "Cancelled")
        fs.rmSync(log().artifact(id), { force: true });
      return result;
    } catch {
      return prior;
    }
  }
  function localSetup(d, open, memberSession) {
    const opening = d.verb === "openSetup";
    exact(d, "revision selectionScope environment selection" + (opening ? " id name page" : ""));
    const { revision, selectionScope, environment, selection } = d;
    if (environment !== "development" || typeof selectionScope !== "string")
      fail("Choose Development and the current service selection.");
    const verify = () => {
      if (
        !setupReview ||
        setupReview.id !== d.id ||
        Date.now() > setupReview.expires ||
        !same(setupReview.selection, selection) ||
        !selection.includes(d.name) ||
        !["server", "connections", "environment", "plugins"].includes(d.page)
      )
        fail("Review local setup again before opening this service.");
    };
    if (opening) verify();
    const { owners } = scope(d, open);
    const view = read();
    if (!matches(d, view)) fail("The workspace changed. Review local setup again.");
    const dependencies = dependencyReview(view, selection, "start");
    const { report, signature } = setup.describe(
      owners,
      view,
      { revision, selectionScope, environment, selection },
      log(),
      dependencies,
    );
    if (!opening) {
      const id = randomUUID();
      setupReview = { id, selection, signature, expires: Date.now() + 5 * 60 * 1000 };
      return { id, ...report };
    }
    // No asynchronous work between the final comparison and the ordinary
    // service grant. A review never grants a write, install or server start.
    verify();
    if (signature !== setupReview.signature || !matches(d, read()))
      fail("The local settings or service status changed. Review local setup again.");
    const owner = owners.get(d.name);
    owner.app.assertSelection();
    return { id: d.id, name: d.name, page: d.page, session: memberSession(owner.dir, owner.app) };
  }
  function releaseSelection(d, open, memberSession) {
    const opening = d.verb === "openRelease";
    exact(d, "revision selectionScope environment version selection" + (opening ? " id name page" : ""));
    const { revision, selectionScope, environment, selection, version } = d;
    if (!["staging", "production"].includes(environment) || typeof selectionScope !== "string")
      fail("Choose Staging or Production and the current service selection.");
    const verify = () => {
      if (!releaseReview || releaseReview.id !== d.id || d.page !== "releases" ||
          Date.now() >= releaseReview.expires || releaseReview.environment !== environment ||
          !same(releaseReview.selection, selection) || !selection.includes(d.name))
        fail("Review the selected services and release target again.");
    };
    if (opening) verify();
    const { view, owners } = scope(d, open);
    const references = selectionTargets(root, view);
    const profile = log().profiles(references)[environment];
    if (version !== profile.version || profile.review?.length)
      fail("Check the saved selection for this target and review the services again.");
    const { report, signature } = require("./workspace-release-review").describe(
      owners, view, { revision, selectionScope, environment, selection, version }, log(), dependencies(view), profile,
    );
    if (!matches(d, read())) fail("The workspace changed. Review the release selection again.");
    if (!opening) {
      const id = randomUUID();
      releaseReview = { id, selection, environment, signature, expires: Date.now() + 5 * 60 * 1000 };
      return { id, ...report };
    }
    verify();
    if (signature !== releaseReview.signature || version !== log().profiles(references)[environment].version)
      fail("The service settings or local checks changed. Review the release selection again.");
    // This is only the existing child session. Artifact verification,
    // environment binding and approval remain in the service's Releases flow.
    const owner = owners.get(d.name);
    owner.app.assertSelection();
    return { id: d.id, name: d.name, page: d.page, workspaceTarget: environment,
      session: memberSession(owner.dir, owner.app) };
  }
  async function handle(d, open, memberSession) {
    if (closed) fail("Reopen this workspace.");
    if (d.verb === "setup" || d.verb === "openSetup") return localSetup(d, open, memberSession);
    if (d.verb === "releaseSelection" || d.verb === "openRelease") return releaseSelection(d, open, memberSession);
    if (d.verb === "evidence") {
      exact(d, "revision id step");
      const parent = log().get(validID(d.id));
      const step = count(d.step) && parent.steps[d.step];
      const unavailable = () => fail("The service log cannot be verified for this revision. Review its original receipt.");
      if (!step || !step.receipt || parent.task === "export" || d.revision !== parent.revision ||
        !parent.selection.includes(step.name) || !["Passed", "Failed", "Cancelled"].includes(step.state) ||
        (parent.task === "restart" ? !["start", "stop"].includes(step.operation) : step.operation !== parent.task))
        unavailable();
      // Resolve the member and child ID from the parent receipt. The caller
      // cannot request a different service, log file or arbitrary child run.
      const { owners, view } = scope({ revision: parent.revision, selectionScope: parent.selectionScope,
        selection: [step.name] }, open);
      const { app, revision } = owners.get(step.name);
      app.assertSelection();
      const config = await app.console.handle("settings", { action: "read" });
      if (config.binding) unavailable();
      const { state, run } = await app.console.handle("operations", { action: "lookup", id: validID(step.receipt) });
      const kind = step.operation === "validate" ? "doctor" : step.operation;
      if (state !== "received" || run?.id !== step.receipt || !app.console.workspaceRunIds().has(step.receipt) ||
        run.revision !== revision ||
        run.kind !== kind || run.status !== step.state || !instant(run.started) || !instant(run.finished) ||
        run.started < parent.started || run.finished < run.started) unavailable();
      const current = await app.console.handle("settings", { action: "read" });
      app.assertSelection();
      if (current.binding || config.revision !== current.revision || app.read().revision !== revision ||
        !matches(parent, read()) || !same(log().get(parent.id).steps[d.step], step)) unavailable();
      // Do not include titles, messages, test names, output, environment or
      // release data. Only validated times, counts and identities cross here.
      return {
        id: parent.id, step: d.step, revision: parent.revision, service: step.name, source: revision,
        runtime: view.services.find((service) => service.name === step.name).runtime,
        operation: step.operation, state: run.status, started: run.started, finished: run.finished,
        ...operationEvidence(run, step.readiness),
      };
    }
    if (d.verb === "activity") {
      exact(d, "revision name" + (Object.hasOwn(d, "selectionScope") ? " selectionScope" : ""));
      const { owners, view } = scope({ ...d, selection: [d.name] }, open);
      const { app, revision } = owners.get(d.name);
      const node = view.services.find((service) => service.name === d.name).runtime === "node";
      app.assertSelection();
      const config = await app.console.handle("settings", { action: "read" });
      if (config.binding) fail("Open this service's dedicated tenant console.");
      const result = await app.console.handle("operations", { action: "status", packages: node });
      const migrations = migrationSummary(app.console, revision);
      const current = await app.console.handle("settings", { action: "read" });
      app.assertSelection();
      if (current.binding || current.revision !== config.revision ||
          app.read().revision !== revision || !matches(d, read()))
        fail("The service changed. Reopen its activity log.");
      // Operation labels, private messages, event payloads, paths and operator
      // credentials stay in the member session. Only fixed names leave it.
      const currentIds = app.console.workspaceRunIds();
      const candidates = result.runs.filter((r) =>
        r.revision === revision && (tasks.has(r.kind) || r.kind === "doctor") && instant(r.started));
      const unverifiedRuns = candidates.some((r) => !currentIds.has(r.id));
      const runs = candidates.filter((r) => currentIds.has(r.id))
        .slice(0, 5)
        .map((r) => ({
          task: r.kind === "doctor" ? "validate" : r.kind,
          started: r.started,
          state: ["Passed", "Failed", "Running", "Cancelled"].includes(r.status)
            ? r.status
            : "Outcome unknown",
        }));
      const due = result.schedules.filter(
        (s) =>
          s.enabled &&
          s.next <= Date.now() &&
          (!s.worker || result.worker.status === "Running") &&
          (!s.backup || result.server.status === "Stopped"),
      );
      const packages = ["ready", "manual", "missing"].includes(result.packages?.status)
        ? result.packages.status
        : "unavailable";
      return { runs, queued: due.length, unread: result.inbox.filter((s) => !s.read).length,
        migrations, ...(unverifiedRuns && { unverifiedRuns }), ...(node ? { packages } : {}) };
    }
    if (d.verb === "sourcePreview") {
      exact(d, "id revision selectionScope index page");
      validID(d.id);
      if (
        !sourcePreview ||
        !Number.isSafeInteger(d.index) ||
        d.index < 0 ||
        !Number.isSafeInteger(d.page) ||
        d.page < 0
      )
        fail("Choose one comparison from the current review.");
      return sourcePreview(d);
    }
    if (d.verb === "dependencies") {
      exact(d, "task environment selection revision selectionScope");
      if (d.environment !== "development") fail("Choose Development to review local server dependencies.");
      const view = read();
      const { scope: selectionScope } = selectionTargets(root, view);
      if (view.revision !== d.revision || d.selectionScope !== selectionScope)
        fail("The workspace changed. Reload before reviewing dependencies.");
      if (view.drift || view.architectureDrift)
        fail("Reconcile the workspace and service architecture first.");
      return {
        revision: view.revision,
        selectionScope,
        environment: d.environment,
        ...dependencyReview(view, d.selection, d.task),
      };
    }
    if (d.verb === "read") {
      exact(d, "");
      const view = read();
      const { services, managed, revision } = view;
      const references = selectionTargets(root, view);
      return { services, managed, revision, selectionScope: references.scope,
        recent: log().recent(), profiles: log().profiles(references) };
    }
    if (d.verb === "profile") {
      exact(d, "id environment selection revision version confirmed");
      const { view } = inspect({ list: true });
      if (d.revision !== view.revision) fail("Reopen the workspace before saving this selection.");
      return log().profile(d, view);
    }
    if (d.verb === "plan") return plan(d, open);
    if (d.verb === "commit") return commit(d, open);
    if (d.verb === "download") {
      exact(d, "id");
      return log().download(d.id);
    }
    if (["cancel", "dismiss"].includes(d.verb)) {
      exact(d, "id confirmed");
      if (d.confirmed !== true) fail("Confirm this exact workspace operation.");
      if (d.verb === "dismiss") return log().dismiss(d.id);
      if (pending?.review.id === d.id && !log().get(d.id, true)) {
        const withdrawn = {
          ...pending.review,
          state: "Cancelled",
          started: Date.now(),
          finished: Date.now(),
          steps: pending.review.steps.map((step) => ({
            ...step,
            state: "Skipped",
            reason: "Cancelled before submission",
          })),
        };
        log().begin(withdrawn);
        pending = null;
        log().end(withdrawn);
        return withdrawn;
      }
      const run = log().cancel(d.id);
      if (exporting?.id === d.id) exporting.controller.abort();
      return run;
    }
    if (d.verb === "status") {
      exact(d, "id");
      if (pending?.review.id === d.id && !log().get(d.id, true))
        return { ...pending.review, state: "Unreceived" };
      return reconcile(d.id, open);
    }
    fail("Choose a supported workspace operation.");
  }
  return {
    handle,
    selectionScope: (view) => selectionTargets(root, view).scope,
    active: () => log().active(),
    close() {
      closed = true;
      exporting?.controller.abort();
    },
  };
};
Object.assign(module.exports, { sequence, validateSelection, dependencyReview });
