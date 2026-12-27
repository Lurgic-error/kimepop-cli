const { ValidationError, ConflictError } = require("../builders/errors/types");

// Preserve the authored archive command's signature while keeping an
// explicit, single-record intent. No string (including the exact words
// "Move to trash") or request-supplied object can act as this handle.
const intents = new WeakMap();

function intent(input, idField, id) {
  const { trashReason, version } = input;
  if (
    !Number.isSafeInteger(version) || version < 1 ||
    typeof trashReason !== "string" || !trashReason.trim() ||
    Object.keys(input).some(key => key !== idField && key !== "trashReason" && key !== "version")
  ) throw new ValidationError("Moving a record to trash requires its version and a separate reason.");
  const handle = Object.freeze({});
  intents.set(handle, { id, version, reason: trashReason.trim() });
  return handle;
}

function archive(id, info, previous, session) {
  const request = intents.get(info.archiveReason);
  if (!request) return info;
  if (
    !session || id !== request.id || previous?.version !== request.version ||
    info.version !== request.version + 1 || info.isArchived !== true || previous.isArchived ||
    previous.metadata !== undefined && (
      !previous.metadata || typeof previous.metadata !== "object" || Array.isArray(previous.metadata) ||
      Object.hasOwn(previous.metadata, "kimepopTrash")
    )
  ) throw new ConflictError("Record changed. Reload before moving it to trash.");
  return {
    ...info,
    archiveReason: request.reason,
    metadata: { ...previous.metadata, kimepopTrash: info.version },
  };
}

function restore(info, previous, session) {
  if (!Object.hasOwn(previous?.metadata || {}, "kimepopTrash")) return info;
  if (
    !session || !Number.isSafeInteger(previous.version) || previous.metadata.kimepopTrash !== previous.version ||
    !previous.isArchived || info.isArchived !== false || info.version !== previous.version + 1
  ) throw new ConflictError("Record changed. Reload before restoring it.");
  const metadata = { ...previous.metadata };
  delete metadata.kimepopTrash;
  // A trash restore is reversible. Only an ordinary restore uses the
  // initial status supplied by the existing archive controller.
  return { ...info, metadata, ...(previous.status != null ? { status: previous.status } : {}) };
}

module.exports = { preservesStatus: true, intent, archive, restore, reason: value => intents.get(value)?.reason ?? value };
