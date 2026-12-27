// Only the host picker can grant a workspace root. Bind each review to that
// directory, its services directory, and a single ordered selection.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { UserError } = require("../utils/project");
const { associate } = require("./service-workspace");

function reject(message = "Choose the workspace folder again and review the selected services.") {
  throw new UserError(message);
}
function identity(root) {
  const parts = [root, path.join(root, "services")];
  return parts
    .map((p) => {
      const s = fs.lstatSync(p, { bigint: true, throwIfNoEntry: false });
      if (!s?.isDirectory() || fs.realpathSync(p) !== p)
        reject("Choose a workspace root with a local services directory.");
      return s.dev + "." + s.ino;
    })
    .join("/");
}

module.exports = function association(chooseFolder, open) {
  const attempts = new Map();
  return async (data, signal) => {
    for (const [id, entry] of attempts) if (entry.until <= Date.now()) attempts.delete(id);
    const { action, ticket, assignments, revision } = data;
    const shape = (...keys) => {
      if (Object.keys(data).length !== keys.length + 1 || keys.some((k) => !Object.hasOwn(data, k))) reject();
    };
    if (action === "select") {
      shape();
      if (attempts.size >= 64) reject("Too many recent folder selections. Try again later.");
      const folder = await chooseFolder();
      if (!folder || signal.aborted) return { cancelled: true };
      const root = fs.realpathSync(folder),
        stamp = identity(root);
      if (fs.lstatSync(path.join(root, "services.json"), { throwIfNoEntry: false }))
        reject("This folder already contains services.json. Use Choose folder to open it.");
      const names = fs
        .readdirSync(path.join(root, "services"), { withFileTypes: true })
        .filter((e) => e.isDirectory() && /^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(e.name))
        .map((e) => e.name)
        .sort();
      if (!names.length) reject("No service folders found. Choose the parent of services.");
      const id = randomUUID();
      attempts.set(id, { root, stamp, names, until: Date.now() + 30 * 60 * 1000 });
      return { ticket: id, root, names };
    }
    const entry = attempts.get(ticket);
    if (!entry || identity(entry.root) !== entry.stamp) reject();
    if (action === "preview") {
      shape("ticket", "assignments");
      if (
        entry.committed ||
        !Array.isArray(assignments) ||
        assignments.length > entry.names.length ||
        assignments.some((a) => typeof a !== "string" || !entry.names.includes(a.split("=")[0]))
      )
        reject();
      entry.review = null;
      const result = associate(entry.root, assignments);
      entry.review = { assignments, revision: result.revision };
      return result;
    }
    shape("ticket", "revision");
    if (!entry.review || revision !== entry.review.revision || !["apply", "status"].includes(action))
      reject();
    if (!entry.committed) {
      if (action === "status") return { pending: true };
      associate(entry.root, entry.review.assignments, revision);
      entry.committed = true;
    }
    entry.session ||= open(entry.root);
    return { session: entry.session, revision };
  };
};
