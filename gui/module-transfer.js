// Existing source changes only use two members of the selected services.json.
// No browser-supplied directory, source body, shell command or database URL.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { promisify, isDeepStrictEqual: same } = require("node:util");
const run = promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const project = require("./project");
const ownership = require("./source-ownership");
const { put } = require("./source-files");
const architecture = require("./workspace-architecture");
const check = (ok, reason) => {
  if (!ok) throw new UserError(reason);
};

// A directory grant covers service membership. It does not grant permission
// to run an unrelated sibling's hand-written JavaScript configuration.
// Parse only data and supply a canonical declaration to the staged generator.
function actorSettings(files) {
  const raw = files.get("kimepop.config.js")?.data;
  if (!raw) return {};
  const message = "Use static actor declarations in kimepop.config.js before reviewing ownership.";
  check(raw.length <= 256 * 1024, message);
  const body = require("./source-inspector").staticNodeSpec(raw.toString("utf8"))?.json;
  check(body, message);
  const token =
    /\s+|\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|[A-Za-z_][A-Za-z0-9_]*|-?\d+(?:\.\d+)?|[{}:,\[\]]/y;
  const terms = [];
  while (token.lastIndex < body.length) {
    const next = token.exec(body)?.[0];
    check(next, message);
    if (!/^[\s/]/.test(next)) terms.push(next);
  }
  try {
    const json = terms
      .map((term, i) => {
        const after = terms[i + 1];
        if (term === "," && (after === "}" || after === "]")) return "";
        if (after === ":" && /^[A-Za-z_]/.test(term)) return JSON.stringify(term);
        return term;
      })
      .join(" ");
    const config = JSON.parse(json, (key, value) => {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw Error();
      return value;
    });
    check(
      Object.keys(config).every((k) => k === "actor") &&
        (!Object.hasOwn(config, "actor") ||
          (config.actor && typeof config.actor === "object" && !Array.isArray(config.actor))),
      message,
    );
    return config.actor || {};
  } catch {
    throw new UserError(message);
  }
}

function requireStopped(managed, members) {
  const running = managed.find((entry) => members.includes(entry.name) && entry.status !== "Stopped");
  if (running) throw new UserError("Stop " + running.name + " before changing its module ownership.");
}

function impact(source, destination, module) {
  check(
    source.runtime !== "go" || !["ports", "domain", "application"].includes(module),
    "Reserved Go directories cannot be transferred.",
  );
  const names = source.owns.filter((n) => n === module || n.startsWith(module + "/"));
  check(names.includes(module), "Choose a top-level business module from the current owner.");
  check(
    !source.identity && !destination.identity,
    "Keep the identity provider separate. Move business modules between consumer services.",
  );
  check(
    source.runtime === destination.runtime && source.database === destination.database,
    "Existing service moves require matching runtimes and databases. Review a cross-platform cutover in a separate design.",
  );
  const taken = new Set(destination.owns.map((n) => n.toLowerCase()));
  for (const name of names)
    check(!taken.has(name.toLowerCase()), destination.name + " already owns " + name + ".");
  return { source, destination, names, copy: false, create: false, internal: [] };
}

function checkDependencies(source, transfer) {
  const selected = new Set(transfer.names);
  let fields = 0;
  function inspect(owner, prefix, items) {
    // describeSource has already expanded shorthand fields and removed
    // generator-owned parent keys. Check every other typed reference.
    for (const field of items) {
      if (selected.has(owner)) fields++;
      const path = prefix + "." + field.name;
      if (field.type === "object") inspect(owner, path, field.properties);
      if (field.type !== "polymorphicRef" && field.type !== "ref") continue;
      for (const name of field.arg.split(",")) {
        if (selected.has(owner) !== selected.has(name))
          throw new UserError(
            path +
              " links to " +
              name +
              ". Keep related modules together or replace the reference with an API contract.",
          );
        if (selected.has(name)) transfer.internal.push(path + " → " + name);
      }
    }
  }
  for (const [name, { spec, mod }] of source.sources) {
    const protectedIndex = mod.lockedIndexes?.some((field) => !spec.fields[field]?.parent);
    if (selected.has(name))
      check(
        !spec.iam && !spec.contextPolicy && !spec.accessRules?.length && !mod.lockedViews?.length && !protectedIndex,
        "Review protected settings in " + name + " before transferring ownership.",
      );
    inspect(name, name, mod.fields);
  }
  transfer.counts = { modules: selected.size, fields };
}

function checkedMetadata(snapshot, transfer) {
  const { source, destination, names } = transfer;
  if (!snapshot.metadata.architecture) return;
  const a = structuredClone(snapshot.metadata.architecture);
  const owned = (s, n) => source.name === s && names.includes(n);
  const moved = new Set(a.resources.filter((r) => owned(r.service, r.name)).map((r) => r.id));
  check(
    moved.size === names.length &&
      !a.resources.some((r) => moved.has(r.id) && r.archived) &&
      !a.services.some((s) => s.archived && [source.name, destination.name].includes(s.name)),
    "Restore archived services and modules, then reconcile the saved architecture first.",
  );
  const linked = [
    ...a.integrations.filter((c) => owned(c.source, c.sourceModule) || owned(c.target, c.targetModule)),
    ...a.requirements.filter((r) => owned(r.service, r.module)),
    ...(a.relations || []).filter((r) => moved.has(r.resource)),
  ];
  check(
    !linked.length,
    "Reassign the linked contracts and requirements first · " + linked.map((c) => c.id).join(", "),
  );
  for (const item of a.resources) if (moved.has(item.id)) item.service = destination.name;
  return a;
}

async function regenerate(dir, go) {
  const cli = go
    ? [process.env.KIMEPOP_GO || "kimepop-go"]
    : [process.execPath, require.resolve("../bin/cli")];
  const env = Object.fromEntries(
    ["PATH", "HOME", "NODE_PATH", "GOMAXPROCS", "GOCACHE", "SystemRoot", "TMPDIR", "TEMP"]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
  const config = !go && path.join(dir, "kimepop.config.js");
  const raw = config && fs.existsSync(config) && fs.readFileSync(config);
  if (raw) {
    const actor = actorSettings(new Map([["kimepop.config.js", { data: raw }]]));
    fs.writeFileSync(config, "module.exports = " + JSON.stringify({ actor }) + ";\n");
  }
  try {
    await run(cli[0], [...cli.slice(1), "generate"], { cwd: dir, env, timeout: 60000, maxBuffer: 8 << 20 });
  } catch {
    throw new UserError(
      "Generation failed in the isolated copy. Check module dependencies and both service versions before transferring.",
    );
  } finally {
    if (raw) fs.writeFileSync(config, raw);
  }
  return project.sourceFiles(dir);
}

function changes(before, after) {
  const result = [];
  for (const rel of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(rel),
      next = after.get(rel);
    if (!same(old, next)) result.push({ rel, old, next });
  }
  return result;
}
async function stage(files, initial, go, side) {
  const dir = path.join(initial, side);
  fs.mkdirSync(dir, { mode: 0o700 });
  for (const [rel, file] of files) put(dir, rel, file);
  // Parse the staged declarations again before calling any generator.
  // A changed source cannot substitute executable project configuration.
  const scope = project.describeSource(dir);
  check(scope.design.name === side && scope.go === go, "Refresh the changed service selection.");
  const baseline = await regenerate(dir, go);
  check(
    !changes(files, baseline).length,
    "Reconcile generated files or local edits in " +
      side +
      " first. Review regeneration separately before moving modules.",
  );
  return { dir, files, scope };
}
async function review(root, snapshot, source, destination, module) {
  check(
    !snapshot.view.drift && !snapshot.view.architectureDrift,
    "Reconcile service ownership and project metadata before moving source.",
  );
  const transfer = impact(source, destination, module);
  const metadata = checkedMetadata(snapshot, transfer);
  const go = source.runtime === "go";
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "kp-transfer-"));
  try {
    const before = project.sourceFiles(snapshot.sources.get(source.name).dir),
      target = project.sourceFiles(snapshot.sources.get(destination.name).dir);
    if (!go)
      check(
        same(actorSettings(before), actorSettings(target)),
        "Reconcile the services’ actor settings before moving modules.",
      );
    const from = await stage(before, temporary, go, source.name);
    const to = await stage(target, temporary, go, destination.name);
    checkDependencies(from.scope, transfer);
    const config = (files) => JSON.parse(files.get(".kimepop/state.json").data);
    const state = config(from.files);
    check(
      state.kimepopVersion && state.kimepopVersion === config(to.files).kimepopVersion,
      "Upgrade the services to a matching generator version first.",
    );
    const hashes = ownership.ownedFiles(from.files);
    const folders = (
      go ? ["internal/modules", "internal/domain", "internal/application"] : ["src/modules"]
    ).map((base) => base + "/" + module + "/");
    const included = (rel) => folders.some((dir) => rel.startsWith(dir));
    const specs = new Set(transfer.names.map((name) => from.scope.sources.get(name).rel));
    const folded = folders.map((dir) => dir.toLowerCase());
    for (const rel of to.files.keys())
      check(
        !folded.some((dir) => rel.toLowerCase().startsWith(dir)),
        destination.name + " already contains files in " + module + ".",
      );
    for (const [rel, entry] of from.files)
      if (included(rel)) {
        if (specs.has(rel)) put(to.dir, rel, entry);
        else
          check(
            ownership.unchanged(hashes, rel, entry) ||
              (!Object.hasOwn(hashes, rel) && ownership.generated(rel, entry)),
            "Review the authored code in " +
              rel +
              " separately. Moving a module must not replace local edits.",
          );
      }
    for (const folder of folders) fs.rmSync(path.join(from.dir, folder), { recursive: true, force: true });
    for (const rel of Object.keys(state.authored)) if (included(rel)) delete state.authored[rel];
    fs.writeFileSync(path.join(from.dir, ".kimepop/state.json"), JSON.stringify(state, null, 2) + "\n");

    const services = structuredClone(snapshot.view.services);
    const sources = new Map(snapshot.sources);
    const files = [];
    for (const [entry, svc, receiving] of [
      [from, source, false],
      [to, destination, true],
    ]) {
      const rendered = await regenerate(entry.dir, go);
      const after = project.describeSource(entry.dir);
      const owner = services.find((s) => s.name === svc.name);
      owner.owns = receiving
        ? [...owner.owns, ...transfer.names]
        : owner.owns.filter((n) => !transfer.names.includes(n));
      check(
        same([...after.sources.keys()].sort(), [...owner.owns].sort()),
        "The proposed move changed other module declarations.",
      );
      if (receiving) {
        const { plan } = await import("./web/design.mjs");
        try {
          plan(after.design);
        } catch {
          throw new UserError(
            "Check destination route and field compatibility before moving " + module + ".",
          );
        }
        for (const rel of specs)
          check(
            rendered.get(rel)?.data.equals(from.files.get(rel).data),
            "The destination would change an authored declaration.",
          );
      }
      const delta = changes(entry.files, rendered);
      ownership.protect(entry.files, delta, entry.scope.sources, after.sources);
      for (const c of delta) files.push({ ...c, rel: "services/" + svc.name + "/" + c.rel });
      sources.set(svc.name, {
        ...snapshot.sources.get(svc.name),
        dir: entry.dir,
        snap: { design: after.design },
      });
    }
    if (metadata)
      files.push(
        ...architecture.architectureReview(
          root,
          { ...snapshot, sources, view: { ...snapshot.view, services } },
          metadata,
        ),
      );
    const data = Buffer.from(JSON.stringify({ services }, null, 2) + "\n");
    check(data.length <= 16 << 20, "The service manifest is too large for this change.");
    files.push({ rel: "services.json", old: snapshot.old, next: { data, mode: snapshot.old.mode } });
    return { changes: files, services, transfer };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
// The host remembers only content fingerprints and its own path list. A
// browser can ask about an exact move in its original folder session, never
// point a restore action at a backup or supply bytes.
const signature = (entry) =>
  entry && {
    mode: entry.mode,
    size: entry.data.length,
    hash: createHash("sha256").update(entry.data).digest("hex"),
  };

function undoRecord(receipt, revision, services, transfer, files) {
  const { names, source, destination } = transfer;
  return {
    revision,
    services,
    public: { receipt, names, source: source.name, target: destination.name },
    transfer: { ...transfer, source: destination, destination: source, rollback: true },
    members: [source.name, destination.name],
    files: files.map(({ rel, old, next }) => ({ rel, old: signature(old), next: signature(next) })),
  };
}
function verifiedFile(root, rel, expected) {
  const message = "The source or original backup changed. Check the reviewed files before recovery.";
  try {
    const parts = rel.split("/");
    let file = root;
    for (const [i, part] of parts.entries()) {
      check(part && ![".", ".."].includes(part) && !part.includes("\\"), message);
      file = path.join(file, part);
      const info = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!info && !expected) return undefined;
      if (i < parts.length - 1) {
        check(info?.isDirectory(), message);
        continue;
      }
      check(expected && info?.isFile() && info.nlink === 1 && info.size === expected.size, message);
      const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const stat = fs.fstatSync(descriptor);
        check(stat.dev === info.dev && stat.ino === info.ino && stat.size === expected.size, message);
        const entry = { mode: stat.mode & 0o777, data: fs.readFileSync(descriptor) };
        check(same(signature(entry), expected), message);
        return entry;
      } finally {
        fs.closeSync(descriptor);
      }
    }
  } catch {
    throw new UserError(message);
  }
}
function recover(root, record) {
  const base = ".kimepop/.gui-backups/" + record.public.receipt + "/";
  return record.files.map(({ rel, old, next }) => ({
    rel,
    old: verifiedFile(root, rel, next),
    next: old && verifiedFile(root, base + rel, old),
  }));
}
module.exports = { review, requireStopped, undoRecord, recover, signature, verifiedFile, actorSettings };
