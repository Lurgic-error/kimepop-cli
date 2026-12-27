// Version labels identify past downloads and confirmations, even when only
// a provider still has the bytes. Keep the counter in the same atomic private
// registry as the removal and receipt, without retaining removed filenames.
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const key = (name) => createHash("sha256").update(name).digest("hex");

function checked(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value >= Number.MAX_SAFE_INTEGER)
    throw new UserError("Check the private file version history before continuing.");
  return value;
}

function next(files, history, name) {
  let last = history?.floor === undefined ? 0 : checked(history.floor);
  const removed = history?.removed?.[key(name)];
  if (removed !== undefined) last = Math.max(last, checked(removed));
  for (const file of files) if (file.name === name) last = Math.max(last, checked(file.version));
  return checked(last + 1);
}

function retire(history, file) {
  const id = key(file.name);
  const removed = (history.removed ??= {});
  const previous = removed[id] === undefined ? 0 : checked(removed[id]);
  removed[id] = Math.max(previous, checked(file.version));
  // Bound growth in the 4 MiB operations registry. When compacting, keep
  // the largest retired number as a floor. Labels may skip but never repeat.
  if (Object.keys(removed).length > 4096) {
    history.floor = Math.max(
      history.floor === undefined ? 0 : checked(history.floor),
      ...Object.values(removed).map(checked),
    );
    history.removed = {};
  }
}

module.exports = { next, retire };
