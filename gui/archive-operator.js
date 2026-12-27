// File archives are provisioned outside the project by its local operator.
// The browser selects no path, binary, credentials, object or retention policy.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { pipeline } = require("node:stream/promises");
const execute = require("node:util").promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const { exact, unambiguous } = require("./enterprise-tenant-profile");
const { executable } = require("./go-declarations");
const { writeJSON } = require("./settings");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const validHash = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const validVersion = (value) =>
  typeof value === "string" && value !== "null" && /^[a-z0-9._~+/=-]{1,1024}$/i.test(value);
const running = new Map();
const fail = () => {
  throw new UserError("Check the private archive profile, file permissions, destination and deadline.");
};
const changed = () => {
  throw new UserError("The file or project changed. Reload the review before continuing.");
};
const owned = (s) => process.getuid && s.uid === BigInt(process.getuid()) && !(s.mode & 0o077n);
function directory(file) {
  const info = fs.lstatSync(file, { bigint: true });
  if (!info.isDirectory() || !owned(info) || fs.realpathSync(file) !== file) fail();
}
// Open first, never follow a link and bind the review to the opened file.
function privateFile(file, limit, read) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const s = fs.fstatSync(fd, { bigint: true });
    if (!s.isFile() || !owned(s) || s.nlink !== 1n || s.size < 1n || s.size > limit) fail();
    return read(fd, s);
  } finally {
    fs.closeSync(fd);
  }
}
function document(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
  return privateFile(file, 65536n, (fd) => {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(fd));
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data) || !unambiguous(raw, data)) fail();
    return data;
  });
}
function destination(config, project) {
  const required = ["project", "file", "sha256", "origin", "head", "kms", "until"];
  for (const key of ["version", "put"]) if (Object.hasOwn(config, key)) required.push(key);
  const { origin, head, put, version, kms, until, sha256, file } = config;
  if (
    !exact(config, required) ||
    Object.values(config).some((v) => typeof v !== "string" || !v.trim()) ||
    project !== config.project ||
    !validHash(sha256) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(file) ||
    (version && (put || !validVersion(version))) ||
    !/^arn:aws(?:-[a-z-]+)?:kms:[a-z0-9-]+:\d{12}:key\/[a-zA-Z0-9-]+$/.test(kms) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(until) ||
    !(Date.parse(until) > Date.now()) ||
    new Date(until).toISOString().replace(".000Z", "Z") !== until
  )
    fail();
  const target = new URL(head);
  for (const value of put ? [head, put] : [head]) {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.origin !== origin ||
      url.href !== value ||
      url.username ||
      url.password ||
      url.pathname !== target.pathname ||
      url.pathname === "/" ||
      !url.search ||
      value.includes("#")
    )
      fail();
  }
  return origin + target.pathname;
}
function describe(ctx, revision) {
  const snapshot = ctx.read?.();
  if (!snapshot || ctx.deployment || snapshot.design.runtime !== "go")
    throw new UserError("Open the saved Go project directly to archive a file.");
  if (revision !== snapshot.revision) changed();
  try {
    const dir = ctx.stateDir;
    directory(dir);
    if (dir === ctx.root || dir.startsWith(ctx.root + path.sep)) fail();
    const config = document(path.join(dir, "archive-operator.json"));
    if (!config) return { view: { state: "empty" } };
    const object = destination(config, snapshot.design.name);
    const { file, until, sha256, version, kms } = config;
    const folder = path.join(dir, "archive-files");
    directory(folder);
    const source = path.join(folder, file);
    const info = privateFile(source, 5n << 30n, (_, s) => s);
    const bytes = Number(info.size);
    const scope = digest(
      JSON.stringify(["file", ctx.root, config.project, file, sha256, bytes, object, kms, until, version]),
    );
    const identity = digest([scope, info.dev, info.ino, info.ctimeNs].join(":"));
    const approval = digest([identity, revision].join(":"));
    // Share the destination reservation namespace with journal and service
    // exports. A file cannot reuse an object reserved for either workflow.
    const base = path.join(dir, "archive-" + digest(object) + ".json");
    const saved = document(base),
      proof = document(base + ".verified"),
      status = document(base + ".status");
    if (saved && (!exact(saved, ["approval", "scope"]) || saved.scope !== scope || !validHash(saved.approval)))
      fail();
    if (
      proof &&
      (!exact(proof, ["scope", "approval", "version", "bytes", "sha256", "mode", "retainUntil"]) ||
        !saved ||
        proof.scope !== scope ||
        proof.approval !== saved.approval ||
        !validVersion(proof.version) ||
        (version && proof.version !== version) ||
        proof.bytes !== bytes ||
        proof.sha256 !== sha256 ||
        proof.mode !== "COMPLIANCE" ||
        !validDeadline(proof.retainUntil, until))
    )
      fail();
    if (!saved && !config.put && !version) fail();
    if (
      status &&
      (!exact(status, ["scope", "identity", "verified", "confirmation"]) ||
        !saved ||
        status.scope !== scope ||
        !validHash(status.identity) ||
        typeof status.verified !== "boolean" ||
        (status.verified && !status.confirmation) ||
        (status.confirmation !== null && (!proof || status.confirmation !== digest(JSON.stringify(proof)))))
    )
      fail();
    const current = running.get(dir);
    if (current && current.approval !== approval) changed();
    const state =
      current?.state ||
      (saved
        ? proof && status?.verified && status.identity === identity
          ? "verified"
          : "unknown"
        : version
          ? "unverified"
          : "draft");
    const view = {
      state,
      approval,
      file,
      sha256,
      bytes,
      object,
      until,
      version: proof?.version || version,
      retainUntil: proof?.retainUntil,
    };
    return { config, view, base, scope, saved, proof, source, identity };
  } catch (e) {
    if (e instanceof UserError) throw e;
    fail();
  }
}
function validDeadline(value, minimum) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 19) !== value.slice(0, 19))
    return false;
  // Go receipts retain nanoseconds. A recheck must support the entire
  // immutable deadline, even if the requested minimum was shorter.
  const utc = (stamp) => stamp.slice(0, 19) + stamp.slice(20, -1).padEnd(9, "0");
  return utc(value) >= utc(minimum);
}
// Publish once across processes. A second request must never replace the
// reservation, even if the uploader crashed before receiving a response.
function publish(dir, file, data) {
  const staged = path.join(dir, randomUUID());
  fs.writeFileSync(staged, JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true });
  fs.linkSync(staged, file);
  fs.unlinkSync(staged);
}
async function stage(source, file, view) {
  const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || !owned(stat) || stat.nlink !== 1n || stat.size !== BigInt(view.bytes)) fail();
    const hash = createHash("sha256");
    const stream = fs.createReadStream(source, { fd, autoClose: false, end: view.bytes - 1 });
    stream.on("data", (chunk) => hash.update(chunk));
    await pipeline(stream, fs.createWriteStream(file, { flags: "wx", mode: 0o600 }));
    if (hash.digest("hex") !== view.sha256) fail();
  } finally {
    fs.closeSync(fd);
  }
}

async function perform(ctx, body, job, original, binary) {
  const upload = body.action === "put";
  const id = randomUUID();
  const event = { id, description: upload ? "Lock private archive file" : "Verify private archive file" };
  const journal = require("./activity")(ctx.stateDir, ctx.root);
  let temp,
    recorded = false,
    reserved = false,
    success = false;
  try {
    temp = fs.mkdtempSync(path.join(ctx.stateDir, ".file-archive-"));
    const copy = path.join(temp, "snapshot");
    await stage(original.source, copy, original.view);
    const { view, config, base, saved, scope, proof, identity } = describe(ctx, body.revision);
    if (
      view.approval !== body.approval ||
      (upload && (saved || !config.put)) ||
      !require("./project").checkedSnapshot(ctx.root, body.revision).files.has("kimepop.json")
    )
      changed();
    if (!saved) publish(temp, base, { scope, approval: view.approval });
    reserved = true;
    writeJSON(base + ".status", {
      scope,
      identity,
      verified: false,
      confirmation: proof ? digest(JSON.stringify(proof)) : null,
    });
    journal.append({ ...event, state: "pending" });
    recorded = true;
    const env = {
      KIMEPOP_ARCHIVE_ORIGIN: config.origin,
      KIMEPOP_ARCHIVE_HEAD: config.head,
      KIMEPOP_ARCHIVE_KMS_KEY: config.kms,
      KIMEPOP_ARCHIVE_UNTIL: config.until,
      ...(upload && { KIMEPOP_ARCHIVE_PUT: config.put }),
    };
    const { stdout } = await execute(binary, ["archive", body.action, copy, view.sha256], {
      env,
      cwd: temp,
      timeout: 21 * 60 * 1000,
      maxBuffer: 8192,
    });
    const result = JSON.parse(stdout);
    if (
      result.mode !== "COMPLIANCE" ||
      result.sha256 !== view.sha256 ||
      result.bytes !== view.bytes ||
      !validDeadline(result.retainUntil, view.until) ||
      !validVersion(result.version) ||
      (view.version && result.version !== view.version)
    )
      fail();
    const receipt = {
      scope,
      approval: saved?.approval || view.approval,
      version: result.version,
      retainUntil: result.retainUntil,
      bytes: view.bytes,
      sha256: view.sha256,
      mode: result.mode,
    };
    if (!proof) publish(temp, base + ".verified", receipt);
    const retained = describe(ctx, body.revision).proof;
    if (retained?.version !== result.version || !validDeadline(result.retainUntil, retained.retainUntil))
      changed();
    writeJSON(base + ".status", {
      scope,
      identity,
      verified: true,
      confirmation: digest(JSON.stringify(retained)),
    });
    success = true;
  } catch {
    // Even a timeout or malformed response after reservation is uncertain.
    // Only a check of that same object can establish its current status.
    if (!reserved) job.state = "rejected";
  } finally {
    if (temp) fs.rmSync(temp, { force: true, recursive: true });
    if (recorded)
      journal.append({ ...event, state: success ? "complete" : "unknown", ...(success && { status: 200 }) });
  }
}

module.exports = async function archiveOperator(ctx, body) {
  const action = body?.action;
  const keys = [
    "action",
    "revision",
    ...(action === "review" ? [] : ["approval"]),
    ...(action === "put" ? ["confirmed"] : []),
  ];
  if (
    !["review", "put", "verify"].includes(action) ||
    !exact(body, keys) ||
    !validHash(body.revision) ||
    (action !== "review" && !validHash(body.approval)) ||
    (action === "put" && body.confirmed !== true)
  )
    throw new UserError("Review one private file and confirm the proposed lock.");
  const existing = running.get(ctx.stateDir);
  if (existing?.state === "rejected") running.delete(ctx.stateDir);
  const task = describe(ctx, body.revision);
  if (action === "review") {
    if (existing?.state === "rejected" && task.view.approval === existing.approval && !task.saved)
      task.view.state = "rejected";
    return task.view;
  }
  if (!task.config || task.view.approval !== body.approval) changed();
  if (existing && existing.state !== "rejected")
    throw new UserError("Already processing this file. Check status.");
  const upload = action === "put";
  if (upload && (task.saved || !task.config.put))
    throw new UserError("Already submitted or verification only. Check status.");
  if (!upload && !task.saved && !task.config.version) throw new UserError("No matching archive submission.");
  const binary = executable(ctx.root, ctx.cli);
  const job = { approval: body.approval, state: upload ? "sending" : "checking" };
  running.set(ctx.stateDir, job);
  void perform(ctx, body, job, task, binary)
    .catch(() => {
      job.state = "rejected";
    })
    .finally(() => {
      if (job.state !== "rejected") running.delete(ctx.stateDir);
    });
  return { ...task.view, state: job.state };
};
