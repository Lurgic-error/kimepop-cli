// Opt-in, read-only service endpoints. A public file ID is not a capability.
// A file must be projected on the current record AND readable by the caller
// through the active resolver. A metadata-only authored resolver opts out.
const { randomUUID, createHash } = require("node:crypto");
const { normalizeEntityName } = require("../utils/inflection");
let read;
const modules = new Map();
const attachment = Symbol("verified record file");
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const missing = () => ({ statusCode: 404, headers, body: { success: false } });
function configure(reader) {
  read = typeof reader === "function" ? reader : null;
  if (!read) modules.clear();
}
function bind(spec, model) {
  if (!read || !spec.read || !spec.module) return;
  const fields = spec.fields.filter((f) => ["file", "image", "document"].includes(f.type));
  if (!fields.length) return;
  if (modules.has(spec.read) && modules.get(spec.read)?.module !== spec.module) modules.set(spec.read, null);
  else modules.set(spec.read, { module: spec.module, fields, model });
}
function enabled(permission, entityName) {
  return (
    !!read && modules.get(permission)?.model === entityName.charAt(0).toLowerCase() + entityName.slice(1)
  );
}
function route({ controller, permission, idField, entityName }, download) {
  return async (request) => {
    const resolver = read;
    const spec = modules.get(permission);
    const actor = request.user;
    const recordId = request.params[idField];
    const requested = request.params.attachmentKey;
    if (
      !resolver ||
      !spec ||
      !enabled(permission, entityName) ||
      !recordId ||
      !actor?.userId ||
      Object.keys(request.query || {}).length ||
      (download && !requested)
    )
      return missing();
    const current = await controller(request);
    if (current.statusCode !== 200) return current;
    const row = current.body?.data;
    if (row?.[idField] !== recordId || row.isArchived) return missing();
    const result = [];
    const seen = new Set();
    let bytes;
    for (const field of spec.fields) {
      if (!Object.hasOwn(row, field.name)) continue;
      const value = row[field.name];
      const fileId = field.type === "document" ? value?.fileId : value;
      if (typeof fileId !== "string" || !fileId || seen.has(fileId) || (download && fileId !== requested))
        continue;
      const file = await resolver({ actor, module: spec.module, recordId, fileId, download });
      if (
        !file ||
        file.fileId !== fileId ||
        (field.type === "image" && !file.contentType?.startsWith("image/")) ||
        (field.type === "document" && file.sha256 !== value.sha256)
      )
        continue;
      const { name, contentType, size, sha256, createdAt } = file;
      if (
        typeof name !== "string" ||
        !/^[\p{L}\p{N}_ -][\p{L}\p{N}_ .-]{0,127}$/u.test(name) ||
        !["text/plain", "image/png", "image/jpeg", "application/pdf"].includes(contentType) ||
        !Number.isSafeInteger(size) ||
        size < 1 ||
        size > 8 << 20 ||
        !/^[a-f0-9]{64}$/.test(sha256)
      )
        return missing();
      if (download) {
        if (
          !Buffer.isBuffer(file.bytes) ||
          file.bytes.length !== size ||
          createHash("sha256").update(file.bytes).digest("hex") !== sha256
        )
          return missing();
        bytes = file.bytes;
      }
      result.push({ fileId, name, contentType, size, sha256, createdAt });
      seen.add(fileId);
    }
    if (read !== resolver || (download && !bytes)) return missing();
    // Deny delivery if the application cannot persist the access event.
    const { auditRepository } = require("../audit/auditRepository");
    const action =
      normalizeEntityName(entityName).eventPrefix + (download ? "_FILE_DOWNLOADED" : "_FILES_LISTED");
    await auditRepository.create({
      auditId: randomUUID(),
      actor: { userId: actor.userId },
      action,
      entityId: recordId,
      entityType: entityName,
      occurredAt: new Date(),
    });
    if (!download) return { statusCode: 200, headers, body: { success: true, data: result } };
    const name = encodeURIComponent(result[0].name).replace(
      /['()*]/g,
      (c) => "%" + c.charCodeAt(0).toString(16),
    );
    return {
      statusCode: 200,
      [attachment]: bytes,
      headers: {
        ...headers,
        "Content-Type": result[0].contentType,
        "Content-Disposition": "attachment; filename*=UTF-8''" + name,
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    };
  };
}
module.exports = { configure, bind, enabled, route, attachment };
