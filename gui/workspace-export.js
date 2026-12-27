// Portable workspace source only. Never traverse private console state or a
// caller-supplied path. A completed export is a private, immutable snapshot.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setImmediate } = require("node:timers/promises");
const { UserError } = require("../utils/project");
const archive = require("./generation-archive");
// Receipts outlive the GUI process. An earlier ZIP was screened under a
// weaker policy, so its matching digest alone cannot authorize redelivery.
const privacyVersion = 2;
const current = (artifact) => artifact?.privacyVersion === privacyVersion;

const credential = /\b(?:api[_-]?key|client[_-]?secret|jwt[_-]?(?:refresh[_-]?)?secret|private[_-]?key|(?:aws[_-]?)?secret[_-]?access[_-]?key|(?:access|refresh)[_-]?token|(?:signing|encryption|kimepop[_-]?field)[_-]?key|(?:db[_-]?|pg|postgres[_-]?|mysql[_-]?)?password|token)\b["']?[ \t]*(?::=|:(?!:)|=(?!=))[ \t]*/gi;
function protectedText(text, code) {
  if (
    /\b[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/@:]+:[^\s/@]+@/i.test(text) ||
    /\bauthorization\b["']?\s*[:=]\s*["']?(?:basic|bearer)\s+[a-z0-9._~+/-]+/i.test(text)
  ) return true;
  for (const match of text.matchAll(credential)) {
    const start = match.index + match[0].length;
    const opening = text[start];
    if (!opening || /[\r\n#{\[]/.test(opening)) continue;
    // Compose's required-variable form has an error message and no value.
    // A literal fallback (:-value) still needs the ordinary credential check.
    if (opening === "?" && text.slice(match.index - 2, match.index) === "${") continue;
    const quoted = /["'\x60]/.test(opening);
    // Programs often reference process.env or a runtime argument. Match
    // literal assignments in code and ordinary bare scalar values in config.
    if (code && !quoted) continue;
    const tail = text.slice(start + Number(quoted), start + 160);
    if (quoted && tail.startsWith(opening)) continue;
    if (/^\$(?:[A-Z_]\w*|\{[A-Z_]\w*(?::\?[^{}\r\n]*)?\})(?:["'\x60\s,;]|$)/i.test(tail)) continue;
    return true;
  }
  return false;
}

// The bundled IAM preset explains password whitespace, and its validator
// uses a public example. Never trust a file path or a generated banner alone.
function shippedFixture(file, data) {
  if (file === "src/modules/users/user.spec.js" || file === "src/modules/users/users.spec.js")
    return data.equals(fs.readFileSync(require.resolve("../templates/presets/iam/users.spec.js")));
  if (file !== "src/modules/users/tests/_generated/validators.test.js") return false;
  const spec = require("../utils/spec").normalizeSpec(require("../templates/presets/iam/users.spec.js"), {
    modulePath: "users",
  });
  const body = require("../generators/tests").generateValidatorTest(spec);
  return ["user.spec.js", "users.spec.js"].some((filename) =>
    data.equals(Buffer.from(require("../utils/fs").generatedBanner("js", filename) + body)));
}

function sha(data) {
  return createHash("sha256").update(data).digest("hex");
}
function blocked() {
  throw new UserError(
    "Review the project for credentials, private key material or unsupported source files.",
  );
}
function portable(file, data) {
  if (file === ".env.example") {
    const names = data
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]);
    return Buffer.from(
      names
        .filter(Boolean)
        .map((name) => name + "=\n")
        .join(""),
    );
  }
  if (
    /(?:^|\/)\.(?!gitkeep$|gitignore$|dockerignore$|kimepop\/(?:state|consumer-permissions)\.json$|editorconfig$|prettierrc(?:\.json)?$)[^\/]+/i.test(
      file,
    ) ||
    /(?:^|\/)(?:secrets?|credentials?|local[-_.]?settings|id_rsa|id_ed25519|passwd|users\.csv)(?:\.|\/|$)/i.test(
      file,
    ) ||
    /\.(?:p12|key|pem|db|pfx|kdbx|der|bak|log|sqlite3?|pgdump|dump|zip|tar|gz)(?:-|$)/i.test(file)
  )
    return;
  if (/[\u0000-\u001f\u007f]/.test(file)) blocked();
  const text = data.toString("utf8");
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text)) blocked();
  const code = /\.(?:[cm]?[jt]sx?|go|py|rs|java|kt|php|swift)$/i.test(file);
  if (protectedText(text, code)) {
    if (shippedFixture(file, data)) return data;
    // Generated manuals include connection examples. Remove the whole
    // matching line, including any credentials the developer substituted.
    if (!/\.md$/i.test(file)) blocked();
    return Buffer.from(
      text
        .split("\n")
        .map((line) => (protectedText(line, false) ? "[redacted]" : line))
        .join("\n"),
    );
  }
  return data;
}

function prepare(root, snapshot, d) {
  const { sources, view, metadata, old } = snapshot;
  if (view.revision !== d.revision || sources.size !== d.selection.length)
    throw new UserError("Review the complete current workspace before exporting.");
  const prefix = view.services[0].name + "/";
  const overlay = { [prefix + "services.json"]: old.data };
  if (metadata?.old) overlay[prefix + "project.kimepop.json"] = metadata.old.data;
  const readme = path.join(root, "README.md");
  const stat = fs.lstatSync(readme, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isFile() || stat.size > 16 << 20) blocked();
    const data = fs.readFileSync(readme);
    if (data.length !== stat.size) blocked();
    overlay[prefix + "README.md"] = data;
  }
  return {
    owners: { prefix, sources, overlay },
    bindings: Object.keys(overlay).map((key) => sha(overlay[key])),
    steps: d.selection.map((name) => ({ name, operation: "export", requires: [] })),
  };
}
async function assemble({ prefix, sources, overlay }, run, signal, progress) {
  for (const [name, bytes] of Object.entries(overlay)) {
    overlay[name] = portable(name, bytes);
    if (!overlay[name]) blocked();
  }
  const budget = await archive.limits(
    os.tmpdir(),
    [...sources.values()].map((s) => s.snap.design),
  );
  const groups = [];
  let count = Object.keys(overlay).length,
    excluded = 0;
  for (const step of run.steps) {
    signal.throwIfAborted();
    step.state = "Running";
    progress();
    const { dir, snap } = sources.get(step.name);
    const { files } = require("./project").checkedSnapshot(dir, snap.revision);
    const entries = [];
    for (const [name, { data }] of files) {
      if (count % 32 === 0) await setImmediate();
      signal.throwIfAborted();
      const bytes = portable(name, data);
      if (!bytes) {
        excluded++;
        continue;
      }
      budget.charge(bytes.length + Buffer.byteLength(name) + 1024);
      entries.push(archive.entry(name, bytes));
      count++;
    }
    groups.push({ prefix: prefix + "services/" + step.name + "/", entries });
    step.state = "Passed";
    step.files = entries.length;
    progress();
    await setImmediate();
  }
  const bytes = await archive.assemble(groups, overlay, signal, budget);
  signal.throwIfAborted();
  return { bytes, artifact: { bytes: bytes.length, files: count, excluded, sha256: sha(bytes), privacyVersion } };
}
module.exports = { prepare, assemble, sha, current };
