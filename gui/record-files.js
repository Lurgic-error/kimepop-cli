// Generated record routes only. Resolve each attachment from its parent, then
// validate the immutable ID, size and digest again after downloading bytes.
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const invalid = () => {
  throw new UserError("Reload attachments. Check the record, account and file permissions.");
};
const media = {
  "text/plain": /\.(txt|csv)$/i,
  "image/png": /\.png$/i,
  "image/jpeg": /\.jpe?g$/i,
  "application/pdf": /\.pdf$/i,
};
function metadata(row) {
  if (!row || typeof row !== "object") invalid();
  const { fileId, name, contentType, size, sha256, createdAt } = row;
  if (
    typeof fileId !== "string" ||
    !/^(?:[a-z0-9]{16,96}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(fileId) ||
    typeof name !== "string" ||
    Buffer.byteLength(name) > 180 ||
    name.trim() !== name ||
    /^[.]|[\/\\:\p{C}]/u.test(name) ||
    typeof contentType !== "string" ||
    !Object.hasOwn(media, contentType) ||
    !media[contentType].test(name) ||
    !Number.isInteger(size) ||
    size < 1 ||
    size > 8 << 20 ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(sha256) ||
    typeof createdAt !== "string" ||
    !Number.isFinite(Date.parse(createdAt))
  )
    invalid();
  return { fileId, name, contentType, size, sha256, createdAt };
}
module.exports = async function recordFiles(info, d, read) {
  const group = info.modules.find((m) => m.name === d.module && m.attachmentReader);
  if (!group?.idField) invalid();
  const base = group.base + "/{" + group.idField + "}/files";
  const route = (suffix = "") =>
    info.routes.find((r) => r.method === "GET" && r.module === d.module && r.path === base + suffix);
  const params = { [group.idField]: d.recordId };
  const result = await read(route(), params);
  const items = result.body?.data;
  if (result.status !== 200 || !Array.isArray(items) || items.length > (group.upload ? 20 : 100)) invalid();
  const files = items.map(metadata);
  if (new Set(files.map((f) => f.fileId)).size !== files.length) invalid();
  if (d.action === "record-files") return { files };
  const expected = files.find((f) => f.fileId === d.fileId && f.sha256 === d.sha256);
  if (!expected) invalid();
  const response = await read(route("/{attachmentKey}"), { ...params, attachmentKey: expected.fileId }, true);
  const bytes = response.body;
  if (
    response.status !== 200 ||
    !Buffer.isBuffer(bytes) ||
    bytes.length !== expected.size ||
    createHash("sha256").update(bytes).digest("hex") !== expected.sha256
  )
    invalid();
  return { data: bytes.toString("base64") };
};
