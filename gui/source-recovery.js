// Keep one original, host-selected generation in this live folder session.
// No browser paths, patches, file contents or arguments can select a backup.
const { isDeepStrictEqual } = require("node:util");
const { UserError } = require("../utils/project");
const { signature, verifiedFile, recover } = require("./module-transfer");
const { publicDefinition, safeText, staticNodeSpec } = require("./source-inspector");

// A reversal cannot retire an active protection or reinstate a previous
// version of a workflow. Only ordinary, readable declarations qualify.
// Unknown module settings keep the original manual recovery procedure.
const ordinary = new Set([
  "name", "singular", "plural", "description", "domain", "basePath", "display",
  "fields", "indexes", "actions", "statuses", "initialStatus", "transitions",
]);
function regularFields(fields) {
  return Object.values(fields).every((f) =>
    f && typeof f === "object" && typeof f.type === "string" &&
    !["sequence", "encrypted", "secret"].includes(f.type) &&
    !f.numbering && !f.immutable && f.updatable !== false && !f.parent && !f.copyOf && !f.computed &&
    (!f.properties || regularFields(f.properties)));
}
function eligible(changes) {
  let declared = false;
  for (const { rel, old, next } of changes) {
    if (rel === "project.kimepop.json" || rel === ".kimepop/consumer-permissions.json") return false;
    if (!/\.spec\.(?:js|json)$/.test(rel)) continue;
    declared = true;
    let original;
    for (const entry of [old, next]) {
      if (!entry) continue;
      const raw = safeText(entry);
      if (!publicDefinition(rel, raw)) return false;
      const { fields, indexes, display, ...rules } = JSON.parse(
        rel.endsWith(".js") ? staticNodeSpec(raw).json : raw,
      );
      if (rules.domain === "iam" || Object.keys(rules).some((key) => !ordinary.has(key)) ||
          !regularFields(fields) || (original && !isDeepStrictEqual(original, rules))) return false;
      original = rules;
    }
  }
  return declared;
}

function record(id, previous, revision, changes, requested, membership) {
  const added = changes.filter((c) => !c.old).map((c) => c.rel);
  return {
    revision, requested, membership,
    public: { receipt: id, previous, count: changes.length },
    files: changes.map(({ rel, old, next }) => ({ rel, old: signature(old), next: signature(next) })),
    manifest: signature({ data: Buffer.from(JSON.stringify(added)), mode: 0o600 }),
  };
}

function available(record, revision, membership) {
  return !!record && record.revision === revision && !membership?.invalid &&
    isDeepStrictEqual(membership, record.membership);
}

function reverse(root, record, receipt, current, membership, localConsole) {
  if (!available(record, current.revision, membership) || record.public.receipt !== receipt)
    throw new UserError("Review the latest source save in its original project session.");
  if (localConsole.sourceBusy())
    throw new UserError("Stop the managed server and wait for project operations and migrations to finish before restoring source.");
  const backup = ".kimepop/.gui-backups/" + record.public.receipt + "/";
  verifiedFile(root, backup + "added.json", record.manifest);
  return recover(root, record);
}

function preview(current, changes, requested, describe) {
  // Use the same redacted before/after classifications as a normal review.
  // Only verified original bytes enter the prior project declaration.
  const files = new Map(current.files);
  for (const { rel, next } of changes) {
    if (next) files.set(rel, next);
    else files.delete(rel);
  }
  const { sources, go } = describe(current);
  return require("./change-review").fileReview(changes, {
    go, requested,
    before: { files: current.files, sources },
    after: { files, sources: describe({ files }).sources },
  });
}
module.exports = { eligible, record, available, reverse, preview };
