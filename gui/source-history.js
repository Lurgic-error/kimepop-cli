// Read-only evidence for saves in one private, selected source folder.
// A history ID is never an apply or restore grant. Store fingerprints, never
// file paths, source text, environment values, review payloads or credentials.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const kinds = new Set([
  "generate",
  "regenerate-module",
  "fmt",
  "spec-migrate",
  "docs",
  "upgrade",
  "add-iam",
  "import-node",
  "upgrade-iam",
  "restore-source",
  "regenerate",
  "move-module",
  "rollback-module",
  "architecture",
  "service",
  "standalone",
  "embedded",
  "sync",
]);
const digest = (data) => createHash("sha256").update(data).digest("base64url");
const fingerprint = (entry) =>
  entry
    ? createHash("sha256")
        .update(String(entry.mode) + "/")
        .update(entry.data)
        .digest("base64url")
    : null;
const privateEntry = (stat) =>
  process.platform === "win32" || (!(stat.mode & 0o077) && stat.uid === process.getuid());
const unavailable = () =>
  new UserError("Check the saved source history in this project’s private console folder.");
function requireSafe(safe) {
  if (!safe) throw unavailable();
}

// Optional counts for plain module declarations only. Use the same public
// projection as source review and never load a module from the project.
function definition(rel, entry) {
  if (!entry || !/^(?:services\/[^/]+\/)?(?:src|internal)\/modules\/.+\.spec\.(?:js|json)$/.test(rel)) return;
  try {
    const { safeText, publicDefinition, staticNodeSpec } = require("./source-inspector");
    const raw = safeText(entry);
    if (!publicDefinition(rel, raw)) return;
    const spec = JSON.parse(rel.endsWith(".js") ? staticNodeSpec(raw)?.json : raw);
    if (spec.iam || Array.isArray(spec.fields) || typeof spec.fields !== "object") return;
    const fields = Object.values(spec.fields);
    return { fields: fields.length, indexed: fields.filter((f) => f?.index === true).length };
  } catch {
    // Unknown, protected and oversized definitions have file status only.
  }
}

function comparisonPage(refs, page, source, backup, files, originals, counts) {
  const offset = page * 12;
  requireSafe(offset < refs.length || (offset === 0 && refs.length === 0));
  const rows = refs.slice(offset, offset + 12).map(([key, old, next], index) => {
    const number = offset + index + 1;
    const file = files.get(key);
    const original = originals.get(key);
    const value = file?.value ?? null;
    const row = {
      number,
      action: !old ? "add" : !next ? "remove" : "update",
      current: !source ? "unknown" : value === next ? "reviewed" : value === old ? "previous" : "changed",
      backup: !old ? "none" : backup && original ? "verified" : "unverified",
    };
    // Withhold counts if any version cannot be safely compared. Recheck
    // current visibility even when the file was previously public.
    const reviewed = counts?.[number];
    if (row.backup === "verified" && backup.manifest && source && file?.definition && original?.definition &&
        Array.isArray(reviewed) && reviewed.length === 2 &&
        reviewed.every((n) => Number.isSafeInteger(n) && n >= 0) && reviewed[1] <= reviewed[0]) {
      row.definition = {
        previous: original.definition,
        reviewed: { fields: reviewed[0], indexed: reviewed[1] },
        current: file.definition,
      };
    }
    return row;
  });
  return { total: refs.length, rows };
}

// Compare only actual checkout entries. Neither a history file nor a browser
// chooses a path to read. Backups are checked separately from the live files.
function compare(root, id, refs, manifest, page, counts) {
  const paths = new Map(refs.map(([key]) => [key, null]));
  const selected = new Set(page === undefined ? [] : refs.slice(page * 12, page * 12 + 12).map(([key]) => key));
  const files = new Map();
  const verifiedOriginals = new Map();
  let source = null,
    backup = null;
  try {
    for (const [rel, entry] of require("./project").sourceFiles(root)) {
      const key = digest(rel);
      if (!paths.has(key)) continue;
      const value = fingerprint(entry);
      paths.set(key, value);
      if (selected.has(key)) {
        const stat = fs.lstatSync(path.join(root, rel));
        files.set(key, { value, definition: stat.isFile() && stat.nlink === 1 && definition(rel, entry) });
      }
    }
    source = { saved: 0, previous: 0, changed: 0 };
    for (const [key, old, next] of refs) {
      const value = paths.get(key);
      if (value === next) source.saved++;
      else if (value === old) source.previous++;
      else source.changed++;
    }
  } catch {
    // A changed or unreadable checkout cannot confirm any set of files.
  }
  try {
    let originals = root;
    for (const part of [".kimepop", ".gui-backups", id]) {
      originals = path.join(originals, part);
      requireSafe(fs.lstatSync(originals).isDirectory());
    }
    const expected = new Map(refs.map(([key, original]) => [key, original]));
    let verified = 0,
      valid = false;
    for (const [rel, entry] of require("./project").sourceFiles(originals)) {
      // An interrupted save can leave prepared copies alongside the backup.
      // Count only the originals bound to this review and the exact manifest.
      const key = digest(rel);
      const reference = expected.get(key);
      if (!reference && rel !== "added.json") continue;
      const stat = fs.lstatSync(path.join(originals, rel));
      if (stat.nlink !== 1 || !stat.isFile()) continue;
      if (rel === "added.json") valid = digest(entry.data) === manifest && privateEntry(stat);
      else if (fingerprint(entry) === reference) {
        verified++;
        if (selected.has(key)) verifiedOriginals.set(key, { definition: definition(rel, entry) });
      }
    }
    backup = { verified, manifest: valid };
  } catch {
    // A missing backup or link never counts as evidence of recovery.
  }
  const result = { source, backup, checkedAt: new Date().toISOString() };
  if (page !== undefined)
    result.comparison = comparisonPage(refs, page, source, backup, files, verifiedOriginals, counts);
  return result;
}

module.exports = function sourceHistory(root) {
  root = fs.realpathSync(root);
  const localConsole = require("./console")(root, []);
  const identity = fs.lstatSync(root, { bigint: true });
  const scope = digest(
    JSON.stringify([root, String(identity.dev), String(identity.ino), String(identity.birthtimeNs)]),
  );
  function outside(base) {
    const rel = path.relative(root, fs.realpathSync(base));
    requireSafe(path.isAbsolute(rel) || rel === ".." || rel.startsWith(".." + path.sep));
  }
  function directory(write) {
    // Asynchronous preflight can outlive the selected folder. Recheck before
    // recording any of its signatures against this session's original owner.
    const now = fs.lstatSync(root, { bigint: true });
    requireSafe(
      now.isDirectory() &&
        now.dev === identity.dev &&
        now.ino === identity.ino &&
        now.birthtimeNs === identity.birthtimeNs &&
        fs.realpathSync(root) === root,
    );
    // directory() creates missing folders. Check the closest existing
    // ancestor first, including private homes reached through a symlink.
    const home = path.resolve(process.env.KIMEPOP_GUI_HOME || path.join(os.homedir(), ".kimepop", "console"));
    let parent = home;
    while (!fs.lstatSync(parent, { throwIfNoEntry: false })) {
      const next = path.dirname(parent);
      requireSafe(next !== parent);
      parent = next;
    }
    outside(parent);
    if (!write && parent !== home) return null;
    const base = localConsole.directory();
    outside(base);
    const dir = path.join(base, "source-history-" + scope);
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) {
      if (!write) return null;
      fs.mkdirSync(dir, { mode: 0o700 });
    } else requireSafe(stat.isDirectory() && privateEntry(stat));
    return dir;
  }
  // Never use a partly published batch as the baseline for the next
  // review. Inspection and recovery remain read-only. A later successful
  // save supersedes older checkpoints, but a rejection does not.
  function checkPublication() {
    const dir = directory(false);
    if (!dir || !fs.readdirSync(dir).some(name => name.endsWith(".pending"))) return;
    let cursor = {};
    for (;;) {
      const page = lookup(cursor);
      const latest = page.items.find(item => item.state !== "rejected");
      if (!latest && page.before) {
        cursor = { before: page.before };
        continue;
      }
      if (latest?.state !== "unconfirmed") return;
      const { source } = lookup({id: latest.id});
      if (source && !source.changed && (!source.saved || !source.previous)) return;
      throw new UserError("A previous source save is incomplete. Open Source history, check the files and recover a separate copy before reviewing another change.");
    }
  }
  function begin(id, kind, changes) {
    requireSafe(typeof id === "string" && uuid.test(id) && kinds.has(kind));
    checkPublication();
    const dir = directory(true);
    const time = Date.now();
    const add = changes.filter((c) => !c.old).map((c) => c.rel);
    const remove = changes.filter((c) => !c.next).length;
    const refs = changes.map((c) => [digest(c.rel), fingerprint(c.old), fingerprint(c.next)]);
    const counts = {};
    changes.forEach(({ rel, old, next }, index) => {
      if (!old || !next) return;
      const shape = definition(rel, next);
      if (shape && definition(rel, old)) counts[index + 1] = [shape.fields, shape.indexed];
    });
    const manifest = digest(JSON.stringify(add));
    let proof = JSON.stringify({ refs, manifest, counts });
    // Preserve the existing history size budget even at workspace scale.
    // Optional field counts must never displace the recovery fingerprints.
    if (Buffer.byteLength(proof) > (80 << 20) - 1024) proof = JSON.stringify({ refs, manifest });
    const header = JSON.stringify({
      scope,
      id,
      time,
      kind,
      add: add.length,
      remove,
      update: refs.length - add.length - remove,
      proof: digest(proof),
    });
    const name = path.join(dir, time + "-" + id + "-" + digest(header));
    // A crash after this point leaves an honest unconfirmed record, even
    // if every file on disk happens to agree with the proposed revision.
    const stage = path.join(dir, ".preparing-" + id);
    fs.writeFileSync(stage, header + "\n" + proof, { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(stage, name + ".pending");
    return (state = "saved") => {
      requireSafe(state === "saved" || state === "rejected");
      fs.renameSync(name + ".pending", name + "." + state);
    };
  }
  function decode(dir, entry, detail, recovery, page) {
    const file = path.join(dir, entry.name);
    const fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0),
    );
    try {
      const stat = fs.fstatSync(fd);
      requireSafe(stat.isFile() && privateEntry(stat) && stat.nlink === 1 && stat.size <= 80 << 20);
      const prefix = Buffer.alloc(1024);
      const size = fs.readSync(fd, prefix, 0, prefix.length, 0);
      const end = prefix.subarray(0, size).indexOf(10);
      requireSafe(end > 0 && digest(prefix.subarray(0, end)) === entry.hash);
      const r = JSON.parse(prefix.subarray(0, end));
      requireSafe(
        r.scope === scope &&
          r.id === entry.id &&
          r.time === entry.time &&
          kinds.has(r.kind) &&
          [r.add, r.update, r.remove].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 524288),
      );
      const item = {
        id: r.id,
        kind: r.kind,
        time: new Date(r.time).toISOString(),
        state: entry.state,
        add: r.add,
        update: r.update,
        remove: r.remove,
      };
      if (!detail) return item;
      const data = fs.readFileSync(fd).subarray(end + 1);
      requireSafe(digest(data) === r.proof);
      const { refs, manifest, counts } = JSON.parse(data);
      requireSafe(Array.isArray(refs) && refs.length === item.add + item.update + item.remove);
      if (recovery) return { item, refs, manifest };
      return { item, ...compare(root, item.id, refs, manifest, page, counts) };
    } finally {
      fs.closeSync(fd);
    }
  }
  function lookup(data, recovery, latestOnly = false) {
    try {
      requireSafe(data && typeof data === "object" && !Array.isArray(data));
      const keys = Object.keys(data).filter((key) => key !== "page");
      const key = keys[0];
      if (Object.hasOwn(data, "page"))
        requireSafe(!recovery && key === "id" && Number.isSafeInteger(data.page) && data.page >= 0 && data.page * 12 < 524288);
      if (keys.length)
        requireSafe(
          keys.length === 1 &&
            ["id", "before"].includes(key) &&
            typeof data[key] === "string" &&
            uuid.test(data[key]),
        );
      const dir = directory(false);
      const ids = new Set();
      const entries = (dir ? fs.readdirSync(dir) : [])
        .filter((name) => !(name.startsWith(".preparing-") && uuid.test(name.slice(11))))
        .map((name) => {
          const match = /^(\d{13})-([a-f0-9-]{36})-([A-Za-z0-9_-]{43})\.(pending|saved|rejected)$/.exec(name);
          requireSafe(match && uuid.test(match[2]) && !ids.has(match[2]));
          ids.add(match[2]);
          return {
            name,
            time: Number(match[1]),
            id: match[2],
            hash: match[3],
            state: match[4] === "pending" ? "unconfirmed" : match[4],
          };
        })
        .sort((a, b) => b.time - a.time || b.id.localeCompare(a.id));
      const index = key ? entries.findIndex((r) => r.id === data[key]) : -1;
      if (key) requireSafe(index >= 0);
      if (latestOnly && entries.slice(0,index).some((entry) => entry.state !== "rejected"))
        throw new UserError("A newer save exists. Check the latest save before recovery.");
      if (key === "id") return decode(dir, entries[index], true, recovery, data.page);
      const page = entries.slice(index + 1, index + 13);
      return {
        items: page.map((e) => decode(dir, e, false)),
        ...(index + 13 < entries.length ? { before: page.at(-1).id } : {}),
      };
    } catch {
      throw unavailable();
    }
  }
  // Reconstruct in memory for both the CLI and the local desktop picker.
  // Neither paths nor the source fingerprints are sent to the browser.
  function recoveryFiles(id, latestOnly) {
    const { item, refs, manifest } = lookup({ id }, true, latestOnly);
    if (item.state !== "unconfirmed") throw new UserError("Choose an unconfirmed save.");
    const originals = path.join(root, ".kimepop", ".gui-backups", id);
    let cursor = root;
    for (const part of [".kimepop", ".gui-backups", id]) {
      cursor = path.join(cursor, part);
      requireSafe(fs.lstatSync(cursor).isDirectory());
    }
    const files = require("./project").sourceFiles;
    const backup = files(originals);
    const list = backup.get("added.json");
    const single = rel => {
      const stat = fs.lstatSync(path.join(originals,rel));
      requireSafe(stat.isFile() && stat.nlink === 1);
      return stat;
    };
    requireSafe(list && privateEntry(single("added.json")) && digest(list.data) === manifest);
    const added = JSON.parse(list.data);
    requireSafe(Array.isArray(added) && added.length === item.add);
    const entries = files(root);
    const proof = createHash("sha256");
    if (latestOnly) {
      for (const [rel, entry] of entries) proof.update(JSON.stringify([rel,fingerprint(entry)]));
    }
    const names = new Map();
    for (const rel of [...added, ...backup.keys()]) {
      if (rel === "added.json" || rel.startsWith(".pending-")) continue;
      names.set(digest(rel), rel);
    }
    requireSafe(names.size === refs.length);
    for (const [key, old, next] of refs) {
      const rel = names.get(key);
      requireSafe(rel && names.delete(key));
      const current = fingerprint(entries.get(rel));
      // A process can stop between unlink and publish. A missing path can
      // be restored in the copy, but never discard a later edit silently.
      if (current && current !== old && current !== next)
        throw new UserError("A reviewed file was edited. Preserve the edit and compare the backup manually.");
      const entry = backup.get(rel);
      requireSafe(fingerprint(entry) === old);
      if (entry) {
        single(rel);
        entries.set(rel,entry);
      } else entries.delete(rel);
    }
    return { entries, reviewed: refs.length, proof: proof.digest("hex") };
  }
  function recover(id, destination) {
    const dir = path.resolve(destination);
    const parent = fs.realpathSync(path.dirname(dir));
    outside(parent);
    const { entries, reviewed } = recoveryFiles(id, false);
    const files = require("./project").sourceFiles;
    const output = path.join(parent,path.basename(dir));
    if (fs.lstatSync(output,{throwIfNoEntry:false})) throw new UserError("Choose an unused recovery folder.");
    fs.mkdirSync(output,{mode:0o700});
    const marker = path.join(output, ".recovery-incomplete");
    try {
      fs.writeFileSync(marker,id,{flag:"wx",mode:0o600});
      const { put } = require("./source-files");
      for (const [rel,entry] of entries) put(output,rel,entry,true);
      const written = files(output);
      requireSafe(written.size === entries.size+1);
      for (const [rel,entry] of entries) requireSafe(fingerprint(written.get(rel)) === fingerprint(entry));
      fs.unlinkSync(marker);
    } catch {
      throw new UserError("Incomplete recovery copy. Do not use it. Check storage and retry in a new folder.");
    }
    return { id, files: entries.size, reviewed };
  }
  function desktopRecovery(chooseParent, guard) {
    return require("./source-recovery-copy")({
      root, chooseParent, guard,
      plan: id => recoveryFiles(id, true),
      location(id) {
        requireSafe(typeof id === "string" && uuid.test(id));
        const history = directory(false);
        requireSafe(history);
        return path.join(path.dirname(history), "source-recovery-" + scope + "-" + id);
      },
    });
  }
  // Compare the last reviewed result, current input and staged result.
  // Use a single, confirmed baseline. Do not present older checkpoints as
  // current after a partial publication, or disclose source or digests.
  function compareReview(changes, files) {
    try {
      const latest = lookup({}).items.find(item => item.state !== "rejected");
      if (latest?.state !== "saved") return;
      const proof = lookup({ id: latest.id }, true);
      if (proof.item.state !== "saved") return;
      const baseline = new Map(proof.refs.map(([key, , saved]) => [key, saved]));
      const rows = new Map(files.map(row => [row.path, row]));
      for (const { rel, old, next } of changes) {
        const row = rows.get(rel);
        const key = digest(rel);
        if (!row || !baseline.has(key)) continue;
        const saved = baseline.get(key);
        const state = saved === fingerprint(old) ? "unchanged"
          : saved === fingerprint(next) ? "revert" : "diverged";
        row.baseline = { id: latest.id, state };
      }
    } catch {
      // A comparison cannot authorize a write. Existing ownership and
      // revision guards are mandatory even without a local checkpoint.
    }
  }
  return { begin, read: data => lookup(data,false), recover, desktopRecovery, compareReview, checkPublication };
};
