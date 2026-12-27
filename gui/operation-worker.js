// Detached worker. Its only inputs are private console files. Never load a
// service, project dependency, CLI, script, URL or credential in this process.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");

const tasks = {
  integrity: "File verification",
  backupCheck: "Backup verification",
  releaseCheck: "Release file verification",
};
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const stamp = () => Date.now();

function readJSON(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 4 << 20) throw Error("Invalid registry.");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
function save(file, value) {
  const tmp = file + "." + randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
function marker(dir, token) {
  if (!uuid.test(token)) throw Error("Invalid worker ID");
  return path.join(dir, "worker.lock");
}
function journal(dir) {
  return readJSON(path.join(dir, "worker.json"), { runs: [], inbox: [], cursor: {} });
}
function alive(owner) {
  if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 0) return false;
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}
function ownerOf(lock) {
  try {
    return readJSON(lock, null);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
function takeLock(lock, token) {
  // Publish a fully written private marker with an exclusive hard link.
  // A second host or a repeated activation cannot overwrite a live owner.
  const staged = lock + "." + randomUUID();
  fs.writeFileSync(staged, JSON.stringify({ pid: process.pid, token }), {
    mode: 0o600,
    flag: "wx",
    flush: true,
  });
  try {
    const previous = ownerOf(lock);
    if (previous && !alive(previous) && uuid.test(previous.token)) {
      const reclaim = lock + ".recover-" + previous.token;
      fs.linkSync(staged, reclaim);
      try {
        if (ownerOf(lock)?.token === previous.token) fs.rmSync(lock, { force: true });
      } finally {
        fs.rmSync(reclaim, { force: true });
      }
    }
    fs.linkSync(staged, lock);
  } finally {
    fs.rmSync(staged, { force: true });
  }
}
function control(dir, worker) {
  if (!worker) return { status: "Stopped" };
  const lock = marker(dir, worker.token);
  const owner = ownerOf(lock);
  if (!alive(owner)) {
    if (!worker.enabled) return { status: "Stopped" };
    return { status: stamp() - worker.started < 15000 ? "Starting" : "Interrupted" };
  }
  return {
    status: worker.enabled && worker.token === owner.token ? "Running" : "Stopping",
    started: worker.started,
  };
}
function launch(dir, token) {
  const child = spawn(process.execPath, [__filename, dir, token], {
    env: {},
    cwd: __dirname,
    stdio: "ignore",
    windowsHide: true,
    detached: true,
  });
  child.on("error", () => {}); // Missing lock is surfaced as Interrupted.
  child.unref();
}

// Use a fixed path for every check and read incrementally. Nothing in a
// manifest can select a path or execute project code.
async function verify(dir, task, registry, signal) {
  if (!Object.hasOwn(tasks, task)) throw Error("Unsupported worker check.");
  const entries =
    task === "backupCheck"
      ? [
          ...readJSON(path.join(dir, "backups.json"), []),
          ...readJSON(path.join(dir, "scheduled-backups.json"), []),
        ].filter((b) => b.status === "complete" && b.operation === "backup")
      : task === "releaseCheck"
        ? registry.releases
        : registry.files;
  for (const item of entries) {
    if (!uuid.test(item.id)) throw Error("Invalid stored item.");
    let file;
    if (task === "integrity") {
      const base = path.join(dir, "blobs");
      if (!fs.lstatSync(base).isDirectory()) throw Error();
      file = path.join(base, item.id);
    } else if (task === "backupCheck") file = path.join(dir, item.id + ".snapshot");
    else {
      const base = path.join(dir, "releases"),
        folder = path.join(base, item.id);
      if (!fs.lstatSync(base).isDirectory() || !fs.lstatSync(folder).isDirectory()) throw Error();
      file = path.join(folder, fs.existsSync(path.join(folder, "api")) ? "api" : "service.zip");
    }
    if (!fs.lstatSync(file).isFile()) throw Error();
    const digest = createHash("sha256");
    for await (const chunk of fs.createReadStream(file, { signal })) digest.update(chunk);
    if (digest.digest("hex") !== item.sha256) throw Error("Digest mismatch.");
  }
  if (!entries.length) return "No saved items to verify.";
  return (
    entries.length + " saved item" + (entries.length === 1 ? "" : "s") + " verified against stored SHA-256."
  );
}
function next(schedule, log) {
  const cursor = log.cursor[schedule.id];
  return cursor?.generation === schedule.generation ? cursor.next : schedule.next;
}
function notice(log, registry, run) {
  const kind = run.status === "Passed" ? "success" : "failure";
  if (!registry.events.includes(kind)) return;
  log.inbox.unshift({
    id: randomUUID(),
    run: run.id,
    kind,
    at: stamp(),
    message: run.title + " · " + run.status,
    read: false,
  });
  log.inbox.length = Math.min(log.inbox.length, 200);
}
async function work(dir, token) {
  const stat = fs.lstatSync(dir);
  if (
    !stat.isDirectory() ||
    (process.platform !== "win32" && (stat.mode & 0o077 || stat.uid !== process.getuid()))
  )
    throw Error();
  const registry = () => readJSON(path.join(dir, "operations.json"), {});
  const active = (data) => data.worker?.enabled && data.worker.token === token;
  if (!active(registry())) return;
  const lock = marker(dir, token);
  // A start approval has exactly one owner. A failed owner requires a new
  // approved token. An old process can neither steal it nor restart itself.
  takeLock(lock, token);
  const file = path.join(dir, "worker.json");
  try {
    if (!active(registry())) return;
    const log = journal(dir);
    for (const run of log.runs) {
      if (run.status !== "Running") continue;
      run.status = "Outcome unknown";
      run.message =
        "The worker exited during verification. Inspect the saved items before the next interval.";
      run.finished = stamp();
      notice(log, registry(), run);
      save(file, log);
    }
    for (;;) {
      const data = registry();
      if (!active(data)) return;
      const scheduled = data.schedules.filter(
        (s) =>
          s.worker === true &&
          uuid.test(s.id) &&
          uuid.test(s.generation) &&
          Number.isInteger(s.minutes) &&
          s.minutes >= 1 &&
          s.minutes <= 43200 &&
          Object.hasOwn(tasks, s.task),
      );
      for (const id of Object.keys(log.cursor))
        if (!scheduled.some((s) => s.id === id)) delete log.cursor[id];
      const job = scheduled.find((s) => s.enabled && next(s, log) <= stamp());
      if (!job) {
        await delay(1500);
        continue;
      }
      const now = stamp();
      const run = {
        id: randomUUID(),
        schedule: job.id,
        revision: job.revision,
        started: now,
        due: next(job, log),
        kind: job.task,
        title: tasks[job.task],
        status: "Running",
        worker: true,
      };
      log.runs = [run, ...log.runs.slice(0, 79)];
      log.cursor[job.id] = { generation: job.generation, next: now + 60000 * job.minutes };
      // Claim and advance the interval in one durable commit. A crash before
      // the result never causes this occurrence to be dispatched twice.
      save(file, log);
      try {
        run.message = await verify(dir, job.task, data, AbortSignal.timeout(300000));
        run.status = "Passed";
      } catch {
        run.status = "Failed";
        run.message = "One or more stored files are unavailable or changed. Check their recorded digests.";
      }
      run.finished = stamp();
      notice(log, registry(), run);
      save(file, log);
    }
  } finally {
    fs.rmSync(lock, { force: true });
  }
}
if (require.main === module)
  work(process.argv[2], process.argv[3]).catch(() => {
    process.exitCode = 1;
  });
module.exports = { tasks, launch, journal, control, next, verify, work, takeLock, ownerOf, alive };
