const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { UserError } = require("./project");

/**
 * Project state — `.kimepop/state.json`.
 *
 * Records a sha256 of every authored file kimepop wrote, keyed by its
 * POSIX path relative to the project root. An authored file whose content
 * still matches its recorded hash has never been touched by a person, so
 * kimepop may keep it in step with the spec (a module README, say). A file
 * with no recorded hash, or a different one, belongs to its author.
 *
 * The file is committed with the project — it must not be gitignored, or a
 * fresh clone would treat every untouched file as edited.
 *
 * `kimepopVersion` says which kimepop the project was created with or last
 * upgraded to. Only create-project and upgrade set it; generate and the
 * add-* commands record hashes and keep whatever version is already there
 * (or none), so running a newer CLI's generate never claims an upgrade that
 * did not happen.
 */

const STATE_DIR = ".kimepop";
const STATE_FILE = "state.json";

function statePath(root) {
  return path.join(root, STATE_DIR, STATE_FILE);
}

function toPosix(relPath) {
  return String(relPath).split(path.sep).join("/");
}

// Normalising CRLF to LF before hashing means a file checked out with git's
// autocrlf (or edited on Windows) hashes the same as the LF content kimepop
// wrote, so isUntouched() does not report every line ending as an edit.
function hashContent(content) {
  const normalized = String(content).replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

function readState(root) {
  const file = statePath(root);
  if (!fs.existsSync(file)) return { authored: {} };
  const raw = fs.readFileSync(file, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    // A hand-edited or merge-conflicted state.json is the realistic failure
    // here, not a code bug — a bare SyntaxError gives no hint of which file
    // is at fault or what to do about it, so it is reported as a UserError
    // naming the file and the fix.
    throw new UserError(
      `${path.join(STATE_DIR, STATE_FILE)} is not valid JSON (${error.message}). Fix or delete it — it only records hashes kimepop can rebuild.`
    );
  }
  return { ...parsed, authored: { ...(parsed.authored || {}) } };
}

/** Writes the state as given: kimepopVersion is kept, set or left out exactly as `state` has it. */
function writeState(root, state) {
  const authored = Object.fromEntries(
    Object.entries(state.authored || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );
  const { kimepopVersion, ...rest } = state;
  const body = { ...(kimepopVersion ? { kimepopVersion } : {}), ...rest, authored };
  fs.mkdirSync(path.join(root, STATE_DIR), { recursive: true });
  fs.writeFileSync(statePath(root), `${JSON.stringify(body, null, 2)}\n`, "utf8");
}

/**
 * Records one or many authored writes:
 *   recordAuthored(root, rel, content[, { kimepopVersion }])
 *   recordAuthored(root, [[rel, content], ...][, { kimepopVersion }])
 * Pass kimepopVersion only from create-project; otherwise the recorded one is kept.
 */
function recordAuthored(root, relPath, content, options) {
  const many = Array.isArray(relPath);
  const entries = many ? relPath : [[relPath, content]];
  const { kimepopVersion } = (many ? content : options) || {};
  if (!entries.length && !kimepopVersion) return;
  const state = readState(root);
  for (const [rel, body] of entries) state.authored[toPosix(rel)] = hashContent(body);
  if (kimepopVersion) state.kimepopVersion = kimepopVersion;
  writeState(root, state);
}

/**
 * Whether a recorded kimepopVersion is `minimum` or later. A project with no
 * recorded version (kimepop 3.0.0 wrote no state; generate never claims one)
 * is not, and neither is anything that is not a release number. A
 * pre-release counts as earlier than the release it leads up to.
 */
function versionAtLeast(version, minimum) {
  const parse = (v) => (typeof v === "string" ? v.match(/^(\d+)\.(\d+)\.(\d+)(-.+)?$/) : null);
  const have = parse(version);
  const want = parse(minimum);
  if (!have || !want) return false;
  for (let i = 1; i <= 3; i++) {
    if (Number(have[i]) !== Number(want[i])) return Number(have[i]) > Number(want[i]);
  }
  return !have[4] || Boolean(want[4]);
}

function isUntouched(root, relPath, content) {
  const recorded = readState(root).authored[toPosix(relPath)];
  return Boolean(recorded) && recorded === hashContent(content);
}

module.exports = {
  readState,
  writeState,
  hashContent,
  recordAuthored,
  isUntouched,
  versionAtLeast,
  STATE_DIR,
};
