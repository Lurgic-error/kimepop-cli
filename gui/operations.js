const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const { runtime, runChecks, tool, toolEnvironment } = require("./operation-runtime");

const fail = (message) => {
  throw new UserError(message);
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const worker = require("./operation-worker");
const backups = require("./operation-backups");
const deadlines = require("./operation-deadlines");
const fileVersions = require("./file-versions");
const results = require("./operation-results");
const notices = require("./operation-notices");
const packages = require("./project-packages");
const checks = require("./operation-checks").titles;
const tasks = {
  backup: "Database backup",
  schema: "Database verification",
  doctor: "Project diagnostics",
  build: "Build project",
  integration: "Integration tests",
  tests: "Generated tests",
  health: "Server health",
  ...worker.tasks,
};
const mime = { "text/plain": ".txt", "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg" };
const eventNames = ["failure", "success", "domain"];
const builtins =
  "payments ledger geo cases licensing inspections syncing locale exchange assist adapters".split(" ");
const instances = new Map();

function fileType(b) {
  if (b.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  if (b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
  if (b.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (!b.includes(0) && !b.toString().includes("\uFFFD")) return "text/plain";
}

function atomic(file, data) {
  const tmp = file + "." + randomUUID();
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600, flag: "wx", flush: true });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
function regular(file, limit) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > limit) fail("Invalid private file.");
  return fs.readFileSync(file);
}
function instance(ctx) {
  const { root, cli, read, env, stateDir } = ctx;
  const file = path.join(stateDir, "operations.json");
  const lock = path.join(stateDir, "operations.lock");
  let owner,
    writers = 0;
  const blobs = path.join(stateDir, "blobs");
  const go = fs.existsSync(path.join(root, "kimepop.json"));
  const readRegistry = () =>
    fs.lstatSync(file, { throwIfNoEntry: false }) ? regular(file, 4 << 20).toString("utf8") : null;
  let saved = readRegistry();
  const data =
    saved !== null
      ? JSON.parse(saved)
      : {
          version: 1,
          runs: [],
          schedules: [],
          inbox: [],
          events: ["failure"],
          files: [],
          storage: { limit: 524288, types: Object.keys(mime) },
          receipts: [],
          releases: [],
          plugins: [],
        };
  function normalize(value) {
    value.builds ??= [];
    value.fileVersions ??= {};
    value.resultProofs ??= [];
    value.notices ??= null;
    // Earlier versions saved runner-defined test names. Keep historical totals
    // without returning those untrusted strings or rewriting the source project.
    for (const run of value.runs) if (run.counts && !run.suites) delete run.failures;
  }
  normalize(data);
  const watcher = deadlines.automation(ctx, data);
  // Long-running projects must not lose the item just reconciled because
  // its original attempt fell outside the ordinary run history window.
  const keepRun = (run, index) =>
    index < 80 ||
    deadlines.unresolved(run, data) ||
    (run.kind === "backup" && run.status === "Outcome unknown") ||
    (run.kind === "execute" &&
      run.status === "Outcome unknown" &&
      (!run.result || data.resultProofs.some((proof) => proof.run === run.id)));
  // The ordinary service history is path-based. A workspace can attest a
  // command for the current folder only if it was recorded there at start.
  function runFolder() {
    const stat = fs.lstatSync(root, { bigint: true });
    if (!stat.isDirectory()) fail("Reopen the original service folder.");
    return hash(JSON.stringify([root, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]));
  }
  function workspaceRunIds() {
    const folder = runFolder();
    return new Set(data.runs.filter((run) => data.runFolders?.[run.id] === folder).map((run) => run.id));
  }
  // A read from Overview must never start a suite, recover a worker or
  // disclose the private run log. Test names and diagnostics stay local.
  function latestTests(revision) {
    if (!owner) refreshRegistry();
    if (closed || storageUnavailable()) fail("Reopen this project to check the test history.");
    const owned = workspaceRunIds();
    const run = data.runs.find(r => r.kind === "tests" && owned.has(r.id));
    if (!run) return null;
    if (run.revision !== revision) return { status: "Older source" };
    const status = ["Passed", "Failed", "Cancelled", "Not started", "Running"].includes(run.status) &&
      (run.status !== "Running" || current?.id === run.id || otherHost()) ? run.status : "Outcome unknown";
    const result = { status };
    if (Number.isSafeInteger(run.started) && run.started > 0 && run.started <= Date.now())
      result.started = run.started;
    if (["Passed", "Failed"].includes(status)) {
      for (const k of ["passed", "failed", "skipped"]) {
        const n = run.counts?.[k];
        if (Number.isSafeInteger(n) && n >= 0) result[k] = n;
      }
    }
    return result;
  }
  const remote = require("./operation-storage")(stateDir);
  const transferring = new Set();
  const extensions = require("./operation-extensions")(ctx);
  const builds = require("./operation-builds")(ctx, go, data, runFolder);
  const releases = require("./operation-release")(ctx, go, data);
  const releaseChecks = require("./release-checks")(ctx, go, data, releases, runFolder);
  const requests = require("./operation-requests")(stateDir);
  let storageError = false;
  // Reading a verified registry again can resolve a temporary read failure.
  // It cannot prove that a failed checkpoint or cleanup ever succeeded.
  let registryReadFailed = false;
  const storageUnavailable = () => storageError || registryReadFailed;
  function save() {
    if (!owner || worker.ownerOf(lock)?.token !== owner || readRegistry() !== saved)
      fail("Project operations changed outside this host. Reopen the project.");
    const next = JSON.stringify(data);
    if (Buffer.byteLength(next) > 4 << 20) fail("The private operation history is full.");
    atomic(file, next);
    saved = next;
    storageError = false;
  }
  function checkpoint() {
    try {
      save();
    } catch {
      storageError = true;
    }
  }
  function recoverOrphanedRuns() {
    let recovered = false;
    for (const run of data.runs)
      if (run.status === "Running") {
        recovered = true;
        run.status = "Outcome unknown";
        run.message = "The host restarted. Check the saved result before trying again.";
        if (run.kind === "execute" && releases.interruptedBeforeLaunch(run)) {
          run.status = "Not started";
          run.finished = Date.now();
          run.message =
            "The host stopped during verification. The runner did not start. Review a signed approval before trying again.";
        }
        if (run.kind === "backup") {
          const item = data.schedules.find((s) => s.id === run.schedule);
          if (item) item.enabled = false;
          run.message =
            "This backup was interrupted. Check status to reconcile the snapshot without running it again.";
        }
      }
    if (recovered) checkpoint();
  }
  function refreshRegistry() {
    registryReadFailed = true;
    const latest = readRegistry();
    if (latest !== saved) {
      if (latest === null) fail("Operation history is missing. Check private storage before continuing.");
      const update = JSON.parse(latest);
      normalize(update);
      // Keep the reference held by the release manager, but never merge a
      // stale in-memory registry with another host's complete replacement.
      Object.keys(data).forEach((key) => delete data[key]);
      Object.assign(data, update);
      saved = latest;
    }
    registryReadFailed = false;
  }
  function otherHost() {
    if (owner) return false;
    try {
      return worker.alive(worker.ownerOf(lock));
    } catch {
      storageError = true;
      return true;
    }
  }
  function releaseIdle() {
    if (!owner || writers || current || watcher.active() || transferring.size || api.status().status !== "Stopped") return;
    try {
      if (worker.ownerOf(lock)?.token === owner) fs.unlinkSync(lock);
    } catch {
      storageError = true;
      return;
    }
    owner = null;
  }
  // A live task or managed server retains the same lease for its callbacks.
  // Idle controllers drop it, so another local GUI can take the next turn.
  function acquire() {
    if (!owner) {
      const token = randomUUID();
      try {
        worker.takeLock(lock, token);
      } catch {
        fail("Another console owns project operations. Check active jobs or the private operations lock.");
      }
      owner = token;
      try {
        refreshRegistry();
        recoverOrphanedRuns();
      } catch (error) {
        releaseIdle();
        throw error;
      }
    }
    writers++;
    return () => {
      writers--;
      releaseIdle();
    };
  }
  function observe(allowCached = false) {
    if (owner) return;
    try {
      refreshRegistry();
      // A live owner's Running rows are never evidence of a crash.
      if (data.runs.some((r) => r.status === "Running") && !otherHost()) {
        const release = acquire();
        release();
      }
    } catch (error) {
      if (!allowCached || saved === null) throw error;
      if (!registryReadFailed) storageError = true;
    }
  }
  const matches = (message, source) => {
    if (data.eventModules?.length && !data.eventModules.includes(source)) return false;
    if (!data.filter) return true;
    const name = message.toUpperCase();
    if (data.match === "exact") return name === data.filter;
    if (data.match === "suffix") return name === data.filter || name.endsWith("_" + data.filter);
    return name.includes(data.filter);
  };
  const push = (kind, message, run, source) => {
    if (data.events.includes(kind) && (kind !== "domain" || matches(message, source))) {
      data.inbox.unshift({
        kind,
        message,
        ...(run ? { run } : {}),
        ...(source ? { module: source } : {}),
        id: randomUUID(),
        at: Date.now(),
        read: false,
      });
      data.inbox.length = Math.min(200, data.inbox.length);
    }
  };
  let current,
    closed = false;
  const reload = require("./operation-reload")(ctx);
  const api = runtime(
    ctx,
    (event, source, entryId) => {
      if (data.events.includes("domain") && matches(event, source)) {
        if (!notices.live(data, api.archiveSource(), source, entryId, event)) return;
        push("domain", event, null, source);
        checkpoint();
      }
    },
    () => {
      reload.pause("process");
      push("failure", "The local server exited unexpectedly.");
      checkpoint();
      releaseIdle();
    },
  );
  const busy = () => transferring.size > 0 || !!current || api.status().status !== "Stopped" || otherHost();
  // Called only by the authenticated service export path. Recheck all mutable
  // bindings when the request finishes. The UI cannot submit event metadata.
  function recoverEvents(options) {
    const { id, source, revision, version, group } = options;
    const check = () => {
      if (
        closed ||
        typeof id !== "string" ||
        !uuid.test(id) ||
        data.receipts.some((r) => r.id === id) ||
        !source ||
        source !== api.archiveSource() ||
        source !== data.notices?.source ||
        !api.status().eventJournal ||
        revision !== api.status().revision ||
        !data.events.includes("domain") ||
        version !== data.version ||
        (data.eventModules?.length && !data.eventModules.includes(group.name))
      )
        fail("Refresh the saved subscription, current service and signed-in account.");
    };
    check();
    return ({ events, owner }) => {
      check();
      const { notices: next, result } = notices.plan(data, source, { ...options, events, owner }, matches);
      const done = requests.begin({ id, action: "recover-events" });
      const previous = data.notices;
      const receipts = data.receipts;
      data.notices = next;
      data.receipts = [
        { id, signature: hash("recovery:" + owner + id), recovery: true },
        ...receipts.slice(0, 511),
      ];
      try {
        save();
      } catch {
        data.notices = previous;
        data.receipts = receipts;
        fail("Could not save event receipts. Check private storage before trying again.");
      } finally {
        done();
      }
      return result;
    };
  }
  const fileById = (id) =>
    data.files.find((f) => f.id === id && uuid.test(id)) || fail("File no longer available.");
  const getBytes = (entry) => {
    if (!fs.lstatSync(blobs).isDirectory() || !uuid.test(entry.id)) fail("Invalid private file directory.");
    const bytes = regular(path.join(blobs, entry.id), 524288);
    if (hash(bytes) !== entry.sha256) fail("Stored bytes do not match the file digest.");
    return bytes;
  };
  function notifications(log) {
    const read = new Set(data.workerRead || []);
    return [...data.inbox, ...log.inbox.map((event) => ({ ...event, read: read.has(event.id) }))]
      .sort((a, b) => b.at - a.at)
      .slice(0, 200);
  }
  // Receipts are independent of read/unread state and project edits. Claim
  // before handing counts to a browser so a lost reply cannot duplicate an alert.
  const desktopScope = hash("kimepop.desktop.v1\0" + stateDir);
  function claimDesktop({ scope, since }) {
    const now = Date.now();
    if (scope !== desktopScope || !Number.isSafeInteger(since) || since < 0 || since > now)
      fail("Check desktop notification settings.");
    const counts = { failure: 0, success: 0, domain: 0 };
    const cutoff = Math.max(since, now - 120000);
    const pending = notifications(worker.journal(stateDir)).filter(
      (e) =>
        !e.read &&
        uuid.test(e.id) &&
        Number.isSafeInteger(e.at) &&
        e.at > cutoff &&
        e.at <= now &&
        eventNames.includes(e.kind) &&
        data.events.includes(e.kind) &&
        (e.kind !== "domain" || matches(e.message, e.module)),
    );
    if (!pending.length) return counts;
    const dir = path.join(stateDir, "desktop");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) fail("Check desktop notification storage.");
    for (const entry of fs.readdirSync(dir)) {
      if (!uuid.test(entry)) continue;
      const marker = path.join(dir, entry);
      try {
        if (fs.lstatSync(marker).mtimeMs < now - 180000) fs.unlinkSync(marker);
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    }
    for (const event of pending) {
      try {
        fs.writeFileSync(path.join(dir, event.id), "", { mode: 0o600, flag: "wx" });
        counts[event.kind]++;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
    }
    return counts;
  }
  function activeGrant(entry) {
    return !!(
      api.origin() &&
      entry.grant &&
      entry.expires > Date.now() &&
      entry.grantStarted === api.status().started
    );
  }
  function status() {
    const foreign = otherHost();
    const log = worker.journal(stateDir);
    const info = worker.control(stateDir, data.worker);
    const runs = log.runs.map((run) =>
      run.status === "Running" && ["Stopped", "Interrupted"].includes(info.status)
        ? {
            ...run,
            status: "Outcome unknown",
            message: "The worker stopped during this check. Review the stored items.",
          }
        : run,
    );
    return structuredClone({
      worker: info,
      backupLock: backups.interrupted(stateDir),
      storageError: storageUnavailable(),
      version: data.version,
      otherHost: foreign,
      server: foreign ? { status: "Other console" } : api.status(),
      ...(!foreign && reload.status() && { reload: reload.status() }),
      runs: [...data.runs, ...runs].sort((a, b) => b.started - a.started).filter(keepRun),
      schedules: data.schedules.map((s) => (s.worker ? { ...s, next: worker.next(s, log) } : s)),
      ...remote.catalogue(),
      storage: data.storage,
      files: data.files.map((f) => ({ ...f, grant: activeGrant(f), transferring: transferring.has(f.id) })),
      events: data.events,
      eventModules: data.eventModules || [],
      recoverySince:
        data.notices?.source && data.notices.source === api.archiveSource() && api.status().eventJournal
          ? data.notices.since
          : null,
      match: data.match || "contains",
      filter: data.filter || "",
      inbox: notifications(log),
      releases: data.releases,
      ...(go && !ctx.deployment && { builds: builds.list(), binaryExtension: process.platform === "win32" ? ".exe" : "" }),
      plugins: data.plugins,
      signed: extensions.installed(),
      available: go
        ? builtins.map((name) => ({
            name,
            installed: fs.existsSync(path.join(root, "internal/addons", name)),
          }))
        : [],
      signing: !!(process.env.KIMEPOP_RELEASE_SIGNING_SEED && process.env.KIMEPOP_RELEASE_KEY),
      runner: !!process.env.KIMEPOP_RELEASE_RUNNER,
      resultKey: results.available(),
      approvalPolicy: require("./operation-authorities").policy(),
      activation: process.env.KIMEPOP_GUI_RELEASES === "enabled",
      current: current?.id ?? null,
    });
  }
  function schedule(id) {
    return data.schedules.find((s) => s.id === id) || fail("Schedule no longer exists.");
  }
  function configure(d) {
    switch (d.action) {
      case "removeBuild":
        builds.remove(d);
        break;
      case "deadlineAutomation":
        data.deadlineAutomation = { paused: !d.enabled, at: Date.now() };
        break;
      case "recoverBackupLock":
        if (d.confirmed !== true || busy()) fail("Stop all jobs and confirm recovery of this database lock.");
        backups.recover(stateDir, d.lock);
        break;
      case "worker": {
        const info = worker.control(stateDir, data.worker);
        if (d.confirmed !== true || typeof d.enabled !== "boolean") fail("Confirm this worker change.");
        if (d.enabled) {
          if (!["Stopped", "Interrupted"].includes(info.status)) fail("A worker is already active.");
          data.worker = { token: randomUUID(), enabled: true, started: Date.now() };
        } else {
          if (!data.worker?.enabled) fail("There is no active worker.");
          data.worker.enabled = false;
        }
        break;
      }
      case "schedule": {
        if (
          (d.worker !== undefined && typeof d.worker !== "boolean") ||
          (d.worker && !Object.hasOwn(worker.tasks, d.task))
        )
          fail("The background worker only runs read-only file checks.");
        if (
          !Object.hasOwn(tasks, d.task) ||
          !Number.isInteger(d.minutes) ||
          d.minutes < 1 ||
          d.minutes > 43200 ||
          (!d.schedule && data.schedules.length >= 24)
        )
          fail("Choose a task and an interval of 1–43,200 minutes. Limit 24 schedules.");
        const s = d.schedule ? schedule(d.schedule) : { id: randomUUID() };
        if (s.backup || (d.task === "backup" && d.schedule))
          fail("Create a separate backup schedule to keep the existing snapshots.");
        if (d.task === "backup") {
          const plan = backups.plan(ctx, d);
          if (
            data.schedules.some((x) => x.backup?.destination.toLowerCase() === plan.destination.toLowerCase())
          )
            fail("Choose a unique backup destination name.");
          s.backup = plan;
        }
        Object.assign(s, {
          task: d.task,
          worker: d.worker === true,
          generation: randomUUID(),
          minutes: d.minutes,
          revision: d.revision,
          next: Date.now() + 60000 * d.minutes,
          enabled: true,
        });
        if (!d.schedule) data.schedules.push(s);
        break;
      }
      case "dispatch": {
        const s = schedule(d.schedule);
        if (
          !s.worker ||
          !s.enabled ||
          worker.control(stateDir, data.worker).status !== "Running" ||
          !Object.hasOwn(worker.tasks, s.task)
        )
          fail("Choose an enabled background check.");
        const log = worker.journal(stateDir);
        if (
          worker.next(s, log) <= Date.now() ||
          log.runs.some((r) => r.schedule === s.id && r.status === "Running")
        )
          fail("This check is already queued.");
        s.generation = randomUUID();
        s.next = Date.now();
        break;
      }
      case "pause": {
        const s = schedule(d.schedule);
        if (typeof d.paused !== "boolean") fail("Choose a schedule action.");
        if (s.backup && !d.paused) {
          if (
            data.runs.some(
              (r) => r.kind === "backup" && r.schedule === s.id && r.status === "Outcome unknown",
            )
          )
            fail("Check the interrupted backup status before resuming.");
          backups.check(ctx, s);
        }
        s.enabled = !d.paused;
        if (s.enabled) {
          s.generation = randomUUID();
          s.revision = d.revision;
          s.next = Date.now() + 60000 * s.minutes;
        }
        break;
      }
      case "unschedule": {
        const s = schedule(d.schedule);
        if (!d.confirmed || d.task !== s.task) fail("Confirm removal of this schedule.");
        data.schedules.splice(data.schedules.indexOf(s), 1);
        break;
      }
      case "notify":
        if (!Array.isArray(d.events) || d.events.some((v) => !eventNames.includes(v)))
          fail("Choose valid events.");
        if (
          d.filter !== undefined &&
          (typeof d.filter !== "string" || !/^[a-zA-Z0-9_.:-]{0,64}$/.test(d.filter))
        )
          fail("Filter events with a name or action.");
        const modules = d.modules === undefined ? data.eventModules || [] : d.modules;
        const names = new Set(read().design.modules.map((m) => m.name));
        if (
          !Array.isArray(modules) ||
          new Set(modules).size !== modules.length ||
          modules.some((name) => !names.has(name))
        )
          fail("Choose current project modules.");
        if (d.match !== undefined && !["exact", "suffix", "contains"].includes(d.match))
          fail("Choose an event match mode.");
        data.eventModules = modules;
        data.match = d.match || "contains";
        data.filter = (d.filter || "").toUpperCase();
        data.events = Array.from(new Set(d.events));
        data.notices = data.events.includes("domain") ? notices.windowFor(api.archiveSource()) : null;
        break;
      case "read": {
        const log = worker.journal(stateDir);
        const visible = notifications(log);
        if (!Array.isArray(d.ids) || d.ids.some((id) => !visible.some((x) => x.id === id)))
          fail("Refresh notifications.");
        for (const x of data.inbox) if (d.ids.includes(x.id)) x.read = true;
        data.workerRead = log.inbox
          .filter((x) => d.ids.includes(x.id) || data.workerRead?.includes(x.id))
          .map((x) => x.id);
        break;
      }
      case "plugin": {
        if (
          !["noStore", "requestId"].includes(d.name) ||
          busy() ||
          d.confirmed !== true ||
          typeof d.enabled !== "boolean"
        )
          fail("Stop the server and confirm this extension change.");
        data.plugins = data.plugins.filter((k) => k !== d.name);
        if (d.enabled) data.plugins.push(d.name);
        break;
      }
      case "storage":
        if (busy()) fail("Stop the local service before changing upload policy.");
        if (data.storage.provider && data.storage.provider !== "local" && !d.provider)
          fail("Choose a destination explicitly.");
        if (
          !Number.isInteger(d.limit) ||
          d.limit < 1 ||
          d.limit > 524288 ||
          !Array.isArray(d.types) ||
          !d.types.length ||
          d.types.some((x) => !Object.hasOwn(mime, x))
        )
          fail("Choose file types and a limit from 1 to 524,288 bytes.");
        data.storage = {
          limit: d.limit,
          types: Array.from(new Set(d.types)),
          configured: true,
          ...remote.policy(d),
        };
        break;
      case "upload": {
        if (
          typeof d.name !== "string" ||
          !/^[\p{L}\p{N}_ -][\p{L}\p{N} _.-]{0,127}$/u.test(d.name) ||
          typeof d.data !== "string" ||
          !data.storage.types.includes(d.type)
        )
          fail("Check the file name and allowed formats.");
        const b = Buffer.from(d.data, "base64");
        if (
          !b.length ||
          b.length > data.storage.limit ||
          b.toString("base64") !== d.data ||
          fileType(b) !== d.type ||
          !d.name.toLowerCase().endsWith(mime[d.type])
        )
          fail("Choose a supported file matching its extension and size limit.");
        if (data.files.length >= 100 || data.files.reduce((n, f) => n + f.size, 0) + b.length > 32 << 20)
          fail("The local store is full. Remove unused versions.");
        fs.mkdirSync(blobs, { mode: 0o700, recursive: true });
        if (!fs.lstatSync(blobs).isDirectory()) fail("Invalid private file directory.");
        const id = randomUUID();
        const version = fileVersions.next(data.files, data.fileVersions, d.name);
        const entry = {
          id,
          name: d.name,
          type: d.type,
          version,
          size: b.length,
          at: Date.now(),
          sha256: hash(b),
        };
        remote.prepare(data.storage, entry, d.profileBinding);
        if (data.storage.days) entry.retainUntil = entry.at + data.storage.days * 86400000;
        fs.writeFileSync(path.join(blobs, id), b, { flag: "wx", mode: 0o600, flush: true });
        data.files.unshift(entry);
        getBytes(entry);
        break;
      }
      case "retryMirror":
      case "checkMirror": {
        const entry = fileById(d.file);
        if (
          !entry.mirror ||
          entry.sha256 !== d.sha256 ||
          (d.action === "retryMirror" &&
            (d.confirmed !== true || !["Rejected", "Missing"].includes(entry.mirror.state)))
        )
          fail("Check the exact S3 copy before continuing.");
        remote.get(entry.mirror.provider, entry.mirror.binding);
        if (d.action === "retryMirror") getBytes(entry);
        entry.mirror.state = "Outcome unknown";
        break;
      }
      case "recoverFile":
        // Transfer and checksum verification complete before any local change.
        break;
      case "link": {
        const entry = fileById(d.file);
        if (d.serverStarted !== undefined && d.serverStarted !== api.status().started)
          fail("The service restarted. Review the file and record on the current server.");
        if (
          go ||
          !api.origin() ||
          entry.sha256 !== d.sha256 ||
          d.confirmed !== true ||
          ![d.actor, d.recordId].every((v) => typeof v === "string" && /^[a-zA-Z0-9_.@:-]{1,128}$/.test(v))
        )
          fail("Choose the exact actor and record while the local server is running.");
        if (
          !read().design.modules.some(
            (m) =>
              m.name === d.module && m.fields.some((f) => ["image", "file", "document"].includes(f.type)),
          )
        )
          fail("Choose a module with a managed file field.");
        if (activeGrant(entry)) fail("Revoke the existing grant before granting access.");
        fileBody(entry.id);
        entry.grant = hash(JSON.stringify([api.status().started, entry.id, d.module, d.recordId, d.actor]));
        entry.grantStarted = api.status().started;
        entry.expires = Date.now() + 900000;
        entry.retained = true;
        break;
      }
      case "unlink": {
        const entry = fileById(d.file);
        if (!entry.grant || d.confirmed !== true) fail("Review this file grant.");
        delete entry.grant;
        delete entry.grantStarted;
        delete entry.expires;
        break;
      }
      case "deleteFile": {
        const entry = fileById(d.file);
        if (
          entry.retained ||
          entry.retainUntil > Date.now() ||
          entry.mirror?.state === "Outcome unknown" ||
          d.confirmed !== true ||
          d.sha256 !== entry.sha256
        )
          fail("Recheck this file version before deletion.");
        getBytes(entry);
        fileVersions.retire(data.fileVersions, entry);
        data.files.splice(data.files.indexOf(entry), 1);
        break;
      }
      default:
        fail("Unknown operation.");
    }
  }
  async function job(task, run, design, signal) {
    if (ctx.deployment && !Object.hasOwn(worker.tasks, task))
      await require("./tenant-storage").verify(ctx.deployment, env(), stateDir);
    if (task === "backup") {
      await backups.capture(ctx, schedule(run.schedule), run);
    } else if (task === "schema") {
      const environment = require("./operation-runtime").runtimeEnvironment(env());
      if (go)
        await tool(cli[0], [...cli.slice(1), "migrate", "verify"], { cwd: root, env: environment, signal });
      else
        await tool(process.execPath, [path.join(__dirname, "operation-node.js"), "verify"], {
          cwd: root,
          env: environment,
          signal,
          limit: 30000,
        });
      run.message = go
        ? "Migration history and stored records checked."
        : "Database and generated storage connection verified.";
    } else if (task === "health") {
      if (design.enterprise) fail("Use an authorized mutual TLS probe for this profile.");
      run.message = (await api.checkHealth(signal)) === "legacy"
        ? "The legacy health endpoint reports a connection. Upgrade the service for a live database check."
        : "The service passed its database readiness check.";
    } else if (Object.hasOwn(worker.tasks, task)) {
      try {
        run.message = await worker.verify(stateDir, task, data, signal);
      } catch {
        fail("A saved item is missing or changed. Compare the stored digest before using the file.");
      }
    } else await runChecks(ctx, task, go, run, signal);
  }
  function start(d, design, automatic = false, watchGrant, releaseCheck) {
    if (current) fail("Wait for the active task to finish.");
    const check = d.action === "run" && typeof d.task === "string" && Object.hasOwn(checks, d.task);
    if (d.action === "run" && (typeof d.task !== "string" || (!check && !Object.hasOwn(tasks, d.task))))
      fail("Unknown task.");
    if (check) {
      if (d.task !== "doctorStrict" && (!go || design.runtime !== "go")) fail("Choose a Go project for this task.");
      if (automatic || d.schedule !== undefined || d.confirmed !== true)
        fail("Confirm this check on the saved project first.");
    }
    const server = api.status();
    if (d.action === "run" && d.task === "backup") {
      const item = schedule(d.schedule);
      if (item.task !== "backup" || !item.enabled || item.worker || (!automatic && d.confirmed !== true))
        fail("Review the exact backup schedule.");
      if (busy() || require("./migration-history")(stateDir).busy())
        fail("Stop active services and database jobs before backing up.");
      backups.check(ctx, item);
    }
    const titles = {
      installPackages: "Install dependencies",
      addBundle: "Add signed extension",
      removeBundle: "Remove signed extension",
      toggleBundle: "Change signed extension state",
      bindBundle: "Bind extension to a new module",
      release: "Build release",
      buildExport: d.format === "package" ? "Development ZIP" : "Development binary",
      checkRelease: releaseCheck?.details.label,
      verifyRelease: "Verify release",
      execute: "Run release",
      extension: "Install extension",
      extensionTest: "Verify extensions",
      start: "Start server",
      stop: "Stop server",
      restart: "Restart server",
      deadlines: deadlines.jobs[d.control],
      run: d.action === "run" ? (check ? checks : tasks)[d.task] : undefined,
    };
    if (!Object.hasOwn(titles, d.action)) fail("Unknown task.");
    const reloading = automatic && d.action === "restart";
    if (watchGrant) titles.start = "Start with reload";
    if (reloading) titles.restart = "Reload server";
    if (d.action === "start" && server.status !== "Stopped") fail("Server already running.");
    if (["stop", "restart"].includes(d.action) && (d.confirmed !== true || server.status !== "Running"))
      fail("Confirm this running server first.");
    if (
      [
        "release",
        "buildExport",
        "checkRelease",
        "verifyRelease",
        "execute",
        "extension",
        "extensionTest",
        "addBundle",
        "removeBundle",
        "bindBundle",
        "toggleBundle",
      ].includes(d.action) &&
      busy()
    )
      fail("Stop the server before managing releases and extensions.");
    if (["bindBundle","toggleBundle"].includes(d.action) && !go) fail("Module binding requires a Go project.");
    if (["addBundle", "removeBundle", "bindBundle", "toggleBundle"].includes(d.action)) {
      extensions.check(d);
    }
    if (d.action === "release") {
      releases.checkedVersion(d.versionName);
      if (d.confirmed !== true) fail("Confirm the build.");
    }
    if (d.action === "verifyRelease") releases.entry(d.release);
    const release = d.action === "execute" ? releases.accepted(d) : undefined;
    if (release) titles.execute = release.action === "deploy" ? "Deploy release" : "Roll back release";
    if (d.action === "extension" && (!go || !builtins.includes(d.name) || d.confirmed !== true))
      fail("Confirm a supported Go extension.");
    if (d.action === "extension") extensions.check(d);
    const controller = new AbortController();
    const run = {
      id: d.id,
      status: "Running",
      title: titles[d.action],
      kind: d.action === "run" ? d.task : d.action,
      started: Date.now(),
      revision: d.revision,
      ...(typeof d.schedule === "string" && uuid.test(d.schedule) ? { schedule: d.schedule } : {}),
      ...(release ? { release, releasePhase: "preflight" } : {}),
      ...(releaseCheck && { check: releaseCheck.details }),
      ...(d.action === "deadlines" && { binding: d.binding, control: d.control, ...(d.job && { job: d.job }) }),
      ...(automatic && d.action === "deadlines" && { automatic: true }),
      ...(automatic && d.task === "backup" ? { occurrence: d.occurrence } : {}),
    };
    const previous = data.runs;
    const previousFolders = data.runFolders;
    const folder = runFolder();
    data.runs = [run, ...data.runs].filter(keepRun);
    // Retain only bindings for retained runs, in the same private write.
    // The public status and lookup projections never include this index.
    data.runFolders = Object.fromEntries(data.runs.map((r) =>
      [r.id, r === run ? folder : previousFolders?.[r.id]]));
    try {
      save();
    } catch {
      data.runs = previous;
      data.runFolders = previousFolders;
      fail("Cannot record this run. Check the private storage directory.");
    }
    current = { id: d.id, controller };
    current.done = (async () => {
      try {
        if (d.action === "installPackages") {
          const { cleanupPending } = await packages.install(ctx, design, d, controller.signal);
          run.message = cleanupPending
            ? "Packages installed. Some temporary files remain in the private console folder. Check its permissions."
            : "Packages installed. Reopen setup to use the new package-lock.json.";
          if (cleanupPending) run.cleanupPending = true;
        }
        if (["addBundle", "removeBundle", "bindBundle", "toggleBundle"].includes(d.action)) {
          await extensions.change(d, controller.signal);
          run.message = d.action === "bindBundle" ? "Module created. Reopen the project to load the saved revision." : "Extension lock updated. Reopen the project to load the saved revision.";
        }
        if (d.action === "release") await releases.build(d, design, run, controller.signal);
        if (d.action === "buildExport") await builds.build(d, design, run, controller.signal);
        if (d.action === "checkRelease") {
          await releaseChecks.execute(releaseCheck, controller.signal, () => operatorEpoch);
          run.message = releaseCheck.details.kind === "preflight"
            ? "Verified the signed source, migration history and database."
            : "Health and readiness both matched the signed commit.";
        }
        if (d.action === "verifyRelease") await releases.validate(d.release, controller.signal, true);
        if (d.action === "execute")
          await releases.execute(d, controller.signal, () => {
            run.releasePhase = "dispatch";
            save();
          });
        if (d.action === "extensionTest" && !go) {
          const verified = extensions.verify();
          run.message =
            "Verified " + verified.size + " signed Node extensions and their pinned dependencies.";
        } else if (d.action === "extension" || d.action === "extensionTest") {
          const args = d.action === "extension" ? ["install", d.name] : ["test"];
          const environment = toolEnvironment(env());
          if (process.env.KIMEPOP_EXTENSION_KEYS)
            environment.KIMEPOP_EXTENSION_KEYS = process.env.KIMEPOP_EXTENSION_KEYS;
          await tool(cli[0], [...cli.slice(1), "extension", ...args], {
            cwd: root,
            env: environment,
            signal: controller.signal,
          });
          if (d.action === "extension")
            run.message = "Installed " + d.name + ". Reopen the project to load the new source revision.";
        }
        if (d.action === "run") await job(d.task, run, design, controller.signal);
        if (d.action === "deadlines")
          await backups.exclusive(stateDir, () =>
            deadlines.run(ctx, data, d, run, controller.signal, automatic ? watcher.authorized : undefined));
        if (watchGrant) reload.begin(watchGrant);
        else if (!reloading && ["start", "stop", "restart"].includes(d.action)) reload.stop();
        if (["stop", "restart"].includes(d.action) && !(await api.stop()))
          fail("The server stopped without confirming a clean shutdown. Check pending writes and the database before starting it again.");
        if (watchGrant || reloading) reload.verify(d.revision);
        if (["start", "restart"].includes(d.action))
          await api.start(
            design,
            d.revision,
            controller.signal,
            data.plugins,
            data.storage.configured ? data.storage : null,
            go ? null : extensions.policy(),
          );
        if (reloading) reload.completed();
        if (["start", "restart"].includes(d.action) && data.notices) {
          if (!api.status().eventJournal) data.notices = null;
          else if (!data.notices.source) data.notices = notices.windowFor(api.archiveSource());
        }
        run.status = "Passed";
      } catch (e) {
        run.status = controller.signal.aborted && run.kind !== "backup" ? "Cancelled" : "Failed";
        if (run.kind === "backup") {
          const item = data.schedules.find((s) => s.id === run.schedule);
          if (item) item.enabled = false;
        }
        if (e instanceof UserError) run.message = e.message;
        else if (run.status === "Cancelled")
          run.message = "Task cancelled. Any changes already made by project code remain in place.";
        else run.message = "Check project dependencies and settings in the trusted project.";
      } finally {
        run.finished = Date.now();
        if ((watchGrant || reloading) && run.status !== "Passed") reload.pause("process");
        if (run.message?.startsWith("Outcome unknown")) run.status = "Outcome unknown";
        if (run.automatic && run.status !== "Passed" && watcher.active())
          watcher.pause("Paused. Refresh deadline status before authorizing another check.");
        push(run.status === "Passed" ? "success" : "failure", run.title + " · " + run.status, run.id);
        current = null;
        checkpoint();
        releaseIdle();
      }
    })();
  }
  function deadlineStatus() {
    const plan = deadlines.preview(ctx, data);
    if (watcher.active()) {
      watcher.ready(plan);
      releaseIdle();
    }
    return { ...status(), deadlines: plan && { ...plan, automation: watcher.status() } };
  }
  let lastOperator = ctx;
  let operatorEpoch = Symbol();
  function observeOperator(operator) {
    if (operator !== lastOperator) {
      reload.pause("session");
      lastOperator = operator;
      operatorEpoch = Symbol();
    }
    if (watcher.active()) {
      watcher.observe(operator);
      releaseIdle();
    }
  }
  async function deadlineRemoval(revision, names, expected, consume) {
    const session = operatorEpoch;
    const check = () => {
      if (closed || session !== operatorEpoch || (expected && expected.session !== session))
        fail("The project operator changed. Review the schedule in this session.");
      if (watcher.active()) fail("Pause automatic checks in Jobs before removing a schedule.");
      if (current || storageUnavailable() || require("./migration-history")(stateDir).busy())
        fail("Finish active operations and check saved Jobs before removing a schedule.");
    };
    check();
    const unlock = acquire();
    try {
      return await backups.exclusive(stateDir, async () => {
        const proof = await deadlines.inactive(ctx, data, revision, names, expected);
        check();
        if (!expected) return { ...proof, session };
        if (proof.signature !== expected.signature)
          fail("The schedule or connection changed. Review the source before applying it.");
        return consume();
      });
    } finally { unlock(); }
  }
  async function handle(d, operator = ctx) {
    if (closed || !d || typeof d.action !== "string") fail("Open a trusted project session.");
    observeOperator(operator);
    // The host can serve this read during a different in-flight write.
    // Defer orphan recovery to a normal operation under the writer lease.
    if (d.action === "lookup") {
      if (!owner) refreshRegistry();
    } else observe(d.action === "status");
    if (["integrationHealth", "integrationStatus", "integrationDeliveries", "redriveIntegration", "integrationReceipt"].includes(d.action)) {
      if (current || otherHost() || read().revision !== d.revision)
        fail("Open the current project and check its running service.");
      const result = await api.integration(d);
      if (closed || read().revision !== d.revision) fail("Project changed. Reopen its service status.");
      return result;
    }
    if (d.action === "backupTarget") return backups.target(ctx);
    if (d.action === "reviewDeadlineRemoval")
      return (await deadlineRemoval(d.revision, [d.module])).summary;
    if (d.action === "desktopStatus") return { scope: desktopScope, now: Date.now() };
    if (d.action === "claimDesktop") return claimDesktop(d);
    if (d.action === "status") {
      if (d.deadlines === true) return deadlineStatus();
      if (go && d.catalog === true && !ctx.deployment && !current) await extensions.verifyCatalogue();
      if (d.packages === true && !go && !ctx.deployment) {
        const result = status();
        if (result.server.status === "Stopped") {
          const project = read();
          result.packages = packages.inspect(ctx, project.design);
          const availability = reload.status(project);
          if (availability) result.reload = availability;
        } else {
          try {
            result.packages = packages.inspect(ctx, read().design);
          } catch {
            // A stopped or paused watcher still needs a reachable Stop action.
            result.packages = { status: "manual" };
          }
        }
        return result;
      }
      return status();
    }
    if (d.action === "download") return { data: getBytes(fileById(d.file)).toString("base64") };
    if (d.action === "downloadMirror") {
      const item = fileById(d.file);
      if (item.sha256 !== d.sha256 || item.mirror?.state !== "Verified") fail("Choose a verified S3 copy.");
      const bytes = await remote.download(item);
      if (fileById(d.file).sha256 !== d.sha256) fail("The file changed.");
      return { data: bytes.toString("base64") };
    }
    if (d.action === "reserveOperation") return requests.reserve(d.operation);
    if (d.action === "lookup" || d.action === "cancelUnreceived") {
      const cancel = d.action === "cancelUnreceived";
      if (cancel && d.confirmed !== true) fail("Confirm cancellation of this unsent request.");
      // A cancellation must re-read committed receipts under the same
      // process lock as dispatch. Lookups stay read-only during a write.
      const unlock = cancel ? acquire() : null;
      try {
        const receipt = data.receipts.find((r) => r.id === d.id);
        const scheduled = worker.journal(stateDir).runs.find((r) => r.id === d.id);
        const run = scheduled || data.runs.find((r) => r.id === d.id);
        if (receipt?.rejected && !run)
          return { received: true, state: "rejected", operation: receipt.rejected };
        const received = !!receipt || !!run;
        return {
          received,
          ...(received ? { state: "received" } : cancel ? requests.cancel(d.id) : requests.check(d.id)),
          ...(receipt?.recovery ? { recovery: true } : {}),
          ...(d.action === "lookup" && d.fileReceipt === true && receipt?.file
            ? { file: { operation: receipt.file.operation, id: receipt.file.id } }
            : {}),
          run,
        };
      } finally {
        unlock?.();
      }
    }
    if (d.action === "extensionFields") return extensions.extract(d);
    if (d.action === "extensionRender" && go) return extensions.render(d);
    if (d.action === "extensionDocs") {
      if (!go || ctx.deployment || busy()) fail("Open a saved Go project and stop active operations.");
      return extensions.documentation(d);
    }
    if (d.action === "reviewPackage") {
      if (!go || !builtins.includes(d.name) || busy() || read().revision !== d.revision)
        fail("Choose a supported Go package and stop active operations.");
      return extensions.reviewPackage(d);
    }
    if (d.action === "reviewToggle") {
      if (!go || busy() || read().revision !== d.revision) fail("Check the Go project and stop active operations.");
      return extensions.reviewToggle(d);
    }
    if (d.action === "reviewBinding") {
      if (!go || busy() || read().revision !== d.revision) fail("Check the Go project and stop active operations.");
      return extensions.reviewBinding(d);
    }
    if (d.action === "reviewRemoval") {
      if (busy() || read().revision !== d.revision) fail("Check the project and stop active operations.");
      return extensions.reviewRemoval(d);
    }
    if (d.action === "inspectBundle") {
      if (busy() || read().revision !== d.revision) fail("Check the project and stop active operations.");
      return extensions.inspect(d);
    }
    if (d.action === "downloadBuild") {
      if (storageUnavailable() || otherHost()) fail("Reopen the original host to check this build.");
      return builds.download(d);
    }
    if (d.action === "reviewReleaseCheck") {
      if (busy() || storageUnavailable() || require("./migration-history")(stateDir).busy())
        fail("Stop the server and finish active tasks before checking a release.");
      return releaseChecks.review(d, operatorEpoch);
    }
    if (d.action === "inspectResult") {
      if (read().revision !== d.revision) fail("Reopen the saved project before reviewing this result.");
      return results.inspect(
        stateDir,
        data.runs.find((r) => r.id === d.run),
        d.packet,
      );
    }
    if (["planRelease", "prepareApproval"].includes(d.action)) {
      if (busy() || read().revision !== d.revision) fail("Check the project and stop active operations.");
      try {
        if (d.action === "prepareApproval") return await releases.prepareApproval(d);
        return await releases.plan(d);
      } catch (e) {
        if (e instanceof UserError) throw e;
        fail("Check the release, approval and operator key. No runner was invoked.");
      }
    }
    if (typeof d.id !== "string" || !uuid.test(d.id)) fail("Missing operation ID.");
    const unlock = acquire();
    try {
      return await mutate(d, operator);
    } finally {
      unlock();
    }
  }
  async function mutate(d, operator) {
    const signature = hash(JSON.stringify(d));
    const receipt = data.receipts.find((r) => r.id === d.id);
    if (receipt) {
      if (receipt.signature !== signature) fail("Operation ID already used.");
      if (receipt.rejected) fail("This request was rejected before it started. Review the saved project.");
      return status();
    }
    const done = requests.begin(d);
    try {
      let project;
      try {
        project = preflight(d);
      } catch (error) {
        // begin verified a live ticket bound to this action. A later error in
        // commit, even a validation error, cannot prove nothing happened.
        if (d.prepared === true && error instanceof UserError) {
          const prior = data.receipts;
          data.receipts = [{ id: d.id, signature, rejected: d.action }, ...prior.slice(0, 511)];
          checkpoint();
          if (storageUnavailable()) data.receipts = prior;
        }
        throw error;
      }
      return await commit(d, signature, project, operator);
    } finally {
      done();
    }
  }
  function preflight(d) {
    // A malformed edit must never strand a process on the local port.
    const project = d.action === "stop" ? { design: {} } : read();
    if (project.revision !== d.revision && d.action !== "stop")
      fail("Project changed. Reopen it to review the current source.");
    if (d.version !== undefined && d.version !== data.version)
      fail("Settings changed. Refresh and review before saving.");
    if (transferring.has(d.file)) fail("Check the active file transfer before changing this version.");
    if (d.action === "buildExport" || d.action === "removeBuild") {
      if (busy() || require("./migration-history")(stateDir).busy())
        fail("Stop the server and finish active operations before changing builds.");
      builds.check(d, project.design);
    }
    if (d.action === "checkRelease") {
      if (busy() || storageUnavailable() || require("./migration-history")(stateDir).busy())
        fail("Stop the server and finish active tasks before checking a release.");
      return { ...project, releaseCheck: releaseChecks.accept(d, operatorEpoch) };
    }
    if (d.action === "deadlines") {
      if (current || require("./migration-history")(stateDir).busy())
        fail("Finish the current operation before checking deadlines.");
      deadlines.preflight(ctx, data, d);
    }
    if (d.action === "deadlineAutomation") {
      if (d.enabled && (current || require("./migration-history")(stateDir).busy()))
        fail("Finish the current operation before starting automatic checks.");
      watcher.check(d);
    }
    if (d.action === "installPackages") {
      if (busy() || require("./migration-history")(stateDir).busy())
        fail("Stop the server and finish active tasks before installing dependencies.");
      packages.check(ctx, project.design, d);
    }
    if (Object.hasOwn(d, "watch")) {
      if (d.action !== "start" || d.watch !== true || d.confirmed !== true || d.prepared !== true ||
          Object.keys(d).some(key => !["action","id","confirmed","watch","revision","prepared","version"].includes(key)))
        fail("Confirm starting this development server with reload.");
      if (busy() || require("./migration-history")(stateDir).busy())
        fail("Finish active operations before starting with reload.");
      return { ...project, reloadGrant: reload.check(project) };
    }
    return project;
  }
  async function commit(d, signature, project, operator) {
    if (d.action === "recoverFile") {
      const item = fileById(d.file);
      if (d.confirmed !== true || item.sha256 !== d.sha256 || item.mirror?.state !== "Verified")
        fail("Review the exact S3 version before restoring.");
      transferring.add(item.id);
      try {
        const bytes = await remote.download(item);
        if (
          closed ||
          data.receipts.some((r) => r.id === d.id) ||
          (d.version !== undefined && data.version !== d.version) ||
          fileById(item.id).sha256 !== item.sha256 ||
          read().revision !== d.revision
        )
          fail("Reopen the changed project before restoring.");
        fs.mkdirSync(blobs, { recursive: true, mode: 0o700 });
        if (!fs.lstatSync(blobs).isDirectory()) fail("Invalid private file directory.");
        atomic(path.join(blobs, item.id), bytes);
      } finally {
        transferring.delete(item.id);
      }
    }
    if (d.action === "checkBackup") {
      const run = data.runs.find(
        (r) => r.id === d.run && r.kind === "backup" && r.status === "Outcome unknown",
      );
      if (!run || busy()) fail("Select an interrupted backup with no active jobs.");
      const previous = { ...run };
      const resolved = await backups.reconcile(stateDir, run);
      if (
        closed ||
        run.status !== "Outcome unknown" ||
        !data.runs.includes(run) ||
        data.receipts.some((r) => r.id === d.id)
      )
        fail("Refresh backup status before continuing.");
      const old = data.receipts;
      data.receipts = [{ id: d.id, signature }, ...old.slice(0, 511)];
      Object.assign(run, resolved, { finished: Date.now() });
      try {
        save();
      } catch {
        data.receipts = old;
        Object.keys(run).forEach((k) => delete run[k]);
        Object.assign(run, previous);
        fail("Could not record this lookup. Check private storage.");
      }
      return status();
    }
    const receipts = data.receipts;
    data.receipts = [{ id: d.id, signature }, ...receipts.slice(0, 511)];
    try {
      if (
        [
          "start",
          "installPackages",
          "stop",
          "restart",
          "run",
          "deadlines",
          "buildExport",
          "checkRelease",
          "release",
          "verifyRelease",
          "execute",
          "extension",
          "extensionTest",
          "addBundle",
          "removeBundle",
          "bindBundle",
          "toggleBundle",
        ].includes(d.action)
      ) {
        start(d, project.design, false, project.reloadGrant, project.releaseCheck);
      } else if (d.action === "resolveResult") {
        const run = data.runs.find((r) => r.id === d.run);
        const result = results.inspect(stateDir, run, d.packet);
        if (d.confirmed !== true || d.digest !== result.digest || d.authority !== result.authority)
          fail("Confirm the exact reviewed result and signer.");
        // The existing attempt and original status never change. Save the
        // signed evidence and operation receipt together or expose neither.
        const previous = data.resultProofs;
        run.result = { ...result, recorded: Date.now() };
        data.resultProofs = [{ run: d.run, packet: structuredClone(d.packet) }, ...previous].slice(0, 160);
        data.version++;
        try {
          save();
        } catch {
          delete run.result;
          data.resultProofs = previous;
          data.version--;
          fail("Could not save this result. Check private storage and retry.");
        }
      } else if (d.action === "cancel") {
        const active = data.runs.find((r) => r.id === d.run);
        if (
          current?.id !== d.run ||
          !active ||
          (!["tests", "doctor", "health", "schema"].includes(active.kind) && !Object.hasOwn(checks, active.kind)) ||
          d.confirmed !== true
        )
          fail("Choose a running check.");
        save();
        current.controller.abort();
      } else {
        // Save the receipt and settings in one atomic rename. Keep references to
        // active runs intact so they can finish even when a settings write fails.
        const { runs, releases, receipts: ignored, ...settings } = data;
        const previous = structuredClone(settings);
        try {
          configure(d);
          // A newer upload can already have the same name when the browser
          // asks about a lost response. Bind the original private version to
          // the receipt atomically, without retaining file data or grant inputs.
          if (d.prepared === true && (d.action === "upload" || d.action === "link"))
            data.receipts[0].file = { operation: d.action, id: d.action === "upload" ? data.files[0].id : d.file };
          data.version++;
          save();
          if (d.action === "deadlineAutomation") watcher.update(d, operator);
        } catch (error) {
          if (d.action === "upload" && data.files.length > previous.files.length) {
            fs.rmSync(path.join(blobs, data.files[0].id), { force: true });
          }
          delete data.eventModules;
          delete data.match;
          delete data.filter;
          delete data.worker;
          delete data.workerRead;
          delete data.deadlineAutomation;
          Object.assign(data, previous);
          if (error instanceof UserError) throw error;
          fail("Could not save these changes. Check private storage and retry.");
        }
      }
    } catch (error) {
      data.receipts = receipts;
      throw error;
    }
    // Persist the reviewed destination and unknown outcome before any PUT.
    // Reconciliation is a GET only, including after a host restart.
    const copy =
      d.action === "upload"
        ? data.files[0]
        : ["checkMirror", "retryMirror"].includes(d.action)
          ? fileById(d.file)
          : null;
    if (copy?.mirror) {
      transferring.add(copy.id);
      try {
        const result = await remote.sync(copy, d.action === "checkMirror" ? undefined : getBytes(copy));
        if (!closed) {
          Object.assign(fileById(copy.id).mirror, result);
          data.version++;
          checkpoint();
        }
      } finally {
        transferring.delete(copy.id);
      }
    }
    if (d.action === "worker" && d.enabled) worker.launch(stateDir, data.worker.token);
    if (d.action === "removeBuild") {
      try {
        builds.discard(d.build);
      } catch {
        storageError = true;
      }
    }
    if (d.action === "deleteFile") {
      // The version is no longer accessible by ID. Remove the private bytes
      // only after the catalog has committed, never before a failed save.
      try {
        fs.unlinkSync(path.join(blobs, d.file));
      } catch {
        storageError = true;
      }
    }
    return d.action === "deadlineAutomation" ? deadlineStatus() : status();
  }
  function due() {
    return data.schedules.find(
      (s) =>
        !s.worker &&
        s.enabled &&
        s.next <= Date.now() &&
        (s.task !== "backup" || (!busy() && !require("./migration-history")(stateDir).busy())),
    );
  }
  const timer = setInterval(() => {
    if (current || closed || writers) return;
    let unlock;
    try {
      observe();
      if (otherHost() || (!due() && !watcher.active() && !reload.ready())) return;
      unlock = acquire();
      if (due()) runDue();
      else if (reload.ready()) runReload();
      else runDeadline();
    } catch {
      // A concurrent claim leaves the interval pending for the next tick.
      if (!registryReadFailed && !otherHost()) storageError = true;
    } finally {
      unlock?.();
    }
  }, 5000);
  function runReload() {
    try {
      if (storageUnavailable() || !owner || transferring.size || require("./migration-history")(stateDir).busy())
        throw Error();
      const project = reload.take(api.status());
      if (project) start({ action: "restart", confirmed: true, id: randomUUID(), revision: project.revision },
        project.design, true);
    } catch {
      reload.pause();
    }
  }
  function runDeadline() {
    try {
      if (storageUnavailable()) throw Error();
      if (require("./migration-history")(stateDir).busy()) return;
      const command = watcher.next();
      if (command) start(command, read().design, true);
    } catch {
      watcher.pause("Paused. Reopen the saved project and review its deadline checks.");
    }
  }
  function runDue() {
    // The winning host can have advanced the cursor since the first check.
    const s = due();
    if (!s) return;
    const occurrence = s.generation + ":" + s.next;
    s.next = Date.now() + s.minutes * 60000;
    try {
      const project = read();
      if (project.revision !== s.revision) throw Error();
      start(
        { action: "run", id: randomUUID(), revision: s.revision, task: s.task, schedule: s.id, occurrence },
        project.design,
        true,
      );
    } catch {
      s.enabled = false;
      push("failure", "Schedule paused. Reopen and review the project before resuming.");
      checkpoint();
    }
  }
  timer.unref();
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    reload.stop();
    watcher.pause("Paused after the project host closed.");
    current?.controller.abort();
    await current?.done;
    await api.stop();
    releaseIdle();
    instances.delete(stateDir);
  }
  function fileBody(id) {
    observe(true);
    const entry = fileById(id);
    if (entry.mirror && entry.mirror.state !== "Verified")
      fail("Verify the S3 copy before granting record access.");
    if (!data.storage.types.includes(entry.type) || entry.size > data.storage.limit)
      fail("This version exceeds current storage limits.");
    return { bytes: getBytes(entry), name: entry.name, type: entry.type };
  }
  return {
    handle,
    observeOperator,
    deadlineRemoval,
    workspaceRunIds,
    latestTests,
    busy,
    fileBody,
    recoverEvents,
    managedServer: () => (otherHost() ? { status: "Other console" } : api.status()),
    readOpenAPI: api.readOpenAPI,
    origin: api.origin,
    archiveSource: api.archiveSource,
    bindIssuer: api.bindIssuer,
    close,
  };
}
module.exports = function operations(ctx) {
  if (!instances.has(ctx.stateDir)) instances.set(ctx.stateDir, instance(ctx));
  return instances.get(ctx.stateDir);
};
