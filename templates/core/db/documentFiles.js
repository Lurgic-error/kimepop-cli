// Private record attachments. Storage belongs to the same deployment and
// transaction as the parent, including the access journal. No public paths,
// network requests or fallback to a field's external resolver.
const { randomUUID, createHash } = require("node:crypto");
const {
  AuthorizationError,
  NotFoundError,
  BusinessRuleError,
  ValidationError,
  ConflictError,
  SystemError,
} = require("../builders/errors/types");
const { enforcePolicy } = require("../utils/policy");
const { hasPermission } = require("../utils/authorize");
const { principals } = require("./fieldPersistence");
const { attachment } = require("./managedFiles");
const sql = require("./sql");
const fileIndex = "_kp_attachment_index";
const fileBody = "_kp_attachment_bytes";
const maxBytes = 8 << 20;
const hash = (input) => createHash("sha256").update(input).digest("hex");
const key = (module, id) => hash(JSON.stringify([module, id]));
const fileId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const ok = (data, statusCode = 200) => ({ statusCode, headers, body: { success: true, data } });
const invalid = () => {
  throw new SystemError("Could not verify stored attachments.");
};
const deny = () => {
  throw new AuthorizationError("Record unavailable.");
};
const types = new Map([
  ["txt", "text/plain"],
  ["pdf", "application/pdf"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
]);

function uploadLimit() {
  const configured = process.env.MAX_UPLOAD_BYTES;
  if (configured === undefined) return maxBytes;
  const n = Number(configured);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(maxBytes, n) : 0;
}

function supported(name, type) {
  return (
    typeof name === "string" &&
    typeof type === "string" &&
    /^[\p{L}\p{N}_ -][\p{L}\p{N}_ .-]{0,126}\.[A-Za-z]{3,4}$/u.test(name) &&
    name.trim() === name &&
    name.length <= 128 &&
    Buffer.byteLength(name) <= 180 &&
    !name.includes("..") &&
    types.get(name.split(".").at(-1).toLowerCase()) === type
  );
}

function content(file) {
  const { name, contentType, bytes } = file || {};
  if (
    !Buffer.isBuffer(bytes) ||
    !bytes.length ||
    bytes.length > uploadLimit() ||
    !supported(name, contentType)
  )
    return false;
  const accepted = process.env.ALLOWED_MIME_TYPES?.split(",").map((type) => type.trim());
  if (accepted && !accepted.includes(contentType)) return false;
  switch (contentType) {
    case "text/plain":
      try {
        return !/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        return false;
      }
    case "image/jpeg":
      return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
    case "image/png":
      return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case "application/pdf":
      return bytes.subarray(0, 5).equals(Buffer.from("%PDF-"));
    default:
      return false;
  }
}

// SQL uses two reserved collection names in its existing private document
// store. MongoDB uses the producing model's connection, never the global one.
function storage(db, session) {
  if (!session) throw new SystemError("Record attachments require a transaction.");
  return {
    async read(collection, record) {
      const row = sql.ready()
        ? await session("kp_documents").where({ collection, record }).first()
        : await db.db.collection(collection).findOne({ _id: record }, { session });
      if (!row) return null;
      try {
        return JSON.parse(row.payload);
      } catch {
        invalid();
      }
    },
    async insert(record, value) {
      const payload = JSON.stringify(value);
      if (sql.ready()) await session("kp_documents").insert({ collection: fileBody, record, payload });
      else await db.db.collection(fileBody).insertOne({ _id: record, payload }, { session });
    },
    async remove(record) {
      const count = sql.ready()
        ? await session("kp_documents").where({ collection: fileBody, record }).del()
        : (await db.db.collection(fileBody).deleteOne({ _id: record }, { session })).deletedCount;
      if (count !== 1) invalid();
    },
    async replace(record, items) {
      if (!items.length) {
        const count = sql.ready()
          ? await session("kp_documents").where({ collection: fileIndex, record }).del()
          : (await db.db.collection(fileIndex).deleteOne({ _id: record }, { session })).deletedCount;
        if (count !== 1) invalid();
        return;
      }
      const payload = JSON.stringify(items);
      if (sql.ready())
        await session("kp_documents")
          .insert({ collection: fileIndex, record, payload })
          .onConflict(["collection", "record"])
          .merge(["payload"]);
      else
        await db.db
          .collection(fileIndex)
          .replaceOne({ _id: record }, { _id: record, payload }, { session, upsert: true });
    },
  };
}

async function index(store, owner) {
  const list = await store.read(fileIndex, owner);
  if (list === null) return [];
  if (!Array.isArray(list) || list.length > 20) invalid();
  const ids = new Set();
  return list.map((item) => {
    const { fileId: id, name, contentType, size, sha256, createdAt } = item || {};
    if (
      typeof id !== "string" ||
      !fileId.test(id) ||
      ids.has(id) ||
      !supported(name, contentType) ||
      !Number.isInteger(size) ||
      size < 1 ||
      size > maxBytes ||
      typeof sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      typeof createdAt !== "string" ||
      !Number.isFinite(Date.parse(createdAt))
    )
      invalid();
    ids.add(id);
    return { fileId: id, name, contentType, size, sha256, createdAt };
  });
}

function binary(bytes, mime, name) {
  return {
    statusCode: 200,
    [attachment]: bytes,
    headers: {
      ...headers,
      "Content-Type": mime,
      "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(name),
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  };
}

async function transfer({ model, request, session, action, id, record, docs }) {
  const owner = key(docs.module, id),
    store = storage(model.db, session);
  const list = await index(store, owner);
  if (action === "listFiles")
    return { response: ok(list), event: "FILES_LISTED", details: { count: list.length } };
  if (action === "uploadFile") {
    if (!content(request.file)) throw new ValidationError("Check the file type, content, name and size.");
    if (list.length >= 20) throw new BusinessRuleError("Each record can have up to 20 files.");
    const { name, contentType, bytes } = request.file;
    const info = {
      fileId: randomUUID(),
      name,
      contentType,
      size: bytes.length,
      sha256: hash(bytes),
      createdAt: new Date().toISOString(),
    };
    await store.insert(info.fileId, { owner, data: bytes.toString("base64") });
    await store.replace(owner, [...list, info]);
    return { response: ok(info, 201), event: "FILE_UPLOADED", details: { fileId: info.fileId } };
  }
  const requested = request.params.attachmentKey;
  const info = list.find((item) => item.fileId === requested);
  if (!info) throw new NotFoundError("Attachment unavailable.");
  const blob = await store.read(fileBody, requested);
  if (
    !blob ||
    blob.owner !== owner ||
    typeof blob.data !== "string" ||
    blob.data.length !== 4 * Math.ceil(info.size / 3)
  )
    invalid();
  const bytes = Buffer.from(blob.data, "base64");
  if (bytes.length !== info.size || hash(bytes) !== info.sha256) invalid();
  if (action === "downloadFile")
    return {
      response: binary(bytes, info.contentType, info.name),
      event: "FILE_DOWNLOADED",
      details: { fileId: requested },
    };
  if (action !== "deleteFile") deny();
  const reason = typeof request.body?.reason === "string" ? request.body.reason.trim() : "";
  if (!reason || Buffer.byteLength(reason) > 500 || Object.keys(request.body).length !== 1)
    throw new ValidationError("Enter one deletion reason, up to 500 bytes.");
  // Under enterprise identity the creator and most recent editor may not
  // delete the evidence themselves.
  if (
    process.env.OIDC_DISCOVERY === "true" &&
    [record.createdBy?.userId, record.lastModifiedBy?.userId].includes(request.user.userId)
  )
    deny();
  await store.remove(requested);
  await store.replace(
    owner,
    list.filter((item) => item.fileId !== requested),
  );
  return {
    response: ok({ fileId: requested, deleted: true }),
    event: "FILE_DELETED",
    details: { fileId: requested },
    reason,
  };
}

// Context rules for the document operation are applied by the scoped
// repository. A file or CSV row must independently satisfy Find as well.
function findAccess(source, context, docs, idField) {
  const policy = source.schema.$kimepopRecordScope?.policy;
  if (!policy) return () => true;
  const p = context.workflowPrincipal;
  const identity =
    context.recordAuthority === undefined
      ? p
      : { ...p, assignments: context.recordAuthority?.(docs.module, p.id) || [] };
  return require("./contextPolicy").plan(policy, identity, docs.module, idField, "find").accepts;
}

function cell(value) {
  if (value == null) return "";
  if (value instanceof Date) value = value.toISOString();
  if (!["string", "number", "boolean"].includes(typeof value))
    throw new SystemError("A selected export column is no longer scalar.");
  let text = String(value);
  if (typeof value === "string" && /^(?:[\t\r\n]|[\s\p{C}]*[=+@\-])/u.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

async function exportPage({ docs, request, repository, session, visible, idField }) {
  const query = request.query || {};
  for (const [k, v] of Object.entries(query)) {
    if (
      typeof v !== "string" ||
      v.length > 256 ||
      (!["limit", "page", "sort", "status"].includes(k) && !docs.exportFields.includes(k))
    )
      throw new ValidationError("Use only public export filters.");
    if (["limit", "page"].includes(k) && (!/^[1-9][0-9]{0,6}$/.test(v) || (k === "limit" && Number(v) > 100)))
      throw new ValidationError("Use a positive page and 1 to 100 records per page.");
    if (
      k === "sort" &&
      !v
        .split(/[\s,]+/)
        .every((token) =>
          [...docs.exportFields, "createdAt", "lastModifiedAt"].includes(token.replace(/^-/, "")),
        )
    )
      throw new ValidationError("Sort by a public column.");
  }
  const checked = docs.list(query);
  if (
    Object.keys(query).some(
      (k) => !["limit", "page", "sort"].includes(k) && !Object.hasOwn(checked.filter, k),
    )
  )
    throw new ValidationError("Select a filterable export column.");
  const result = await repository.findVisible({ ...checked, session, includeArchived: false }, visible);
  const columns = [idField, ...docs.exportFields];
  let csv = columns.join(",") + "\r\n";
  for (const row of result.data) {
    csv += columns.map((k) => cell(row[k])).join(",") + "\r\n";
    if (Buffer.byteLength(csv) > maxBytes) throw new ValidationError("Export fewer rows in this page.");
  }
  const output = binary(Buffer.from(csv), "text/csv; charset=utf-8", docs.entity + ".csv");
  output.headers["X-Kimepop-Has-Next"] = String(result.meta.hasNext);
  output.headers["X-Kimepop-Page"] = String(result.meta.page);
  return {
    response: output,
    event: "EXPORTED",
    details: { count: result.data.length, page: result.meta.page },
  };
}

function bind({ model, repository, append, atomic }) {
  const docs = model.schema.$kimepopDocuments;
  const { idField } = repository;
  return async function documentRequest(action, request) {
    const context = principals.getStore(),
      p = context?.workflowPrincipal,
      operation = context?.recordOperation;
    const csv = action === "export";
    if (
      !(csv
        ? docs.exportFields?.length
        : docs.files && ["listFiles", "uploadFile", "downloadFile", "deleteFile"].includes(action)) ||
      !p?.id ||
      p.id !== request.user?.userId ||
      operation?.action !== action ||
      operation.entity !== docs.entity ||
      operation.idField !== idField ||
      !hasPermission(p.grants, docs.read) ||
      !hasPermission(p.grants, docs.permissions[action]) ||
      context.delivery ||
      context.keyed ||
      context.expiry
    )
      deny();
    if (!csv && Object.keys(request.query || {}).length)
      throw new ValidationError("Remove attachment query parameters.");
    const id = csv ? "@collection" : docs.find(request.params)[idField];
    return atomic(model.db, null, async (session) => {
      const canRead = findAccess(model, context, docs, idField);
      const visible = async (record) => {
        if (record.isArchived || !canRead(record)) return false;
        try {
          await enforcePolicy(docs.authorize(request.user, structuredClone(record)));
          return true;
        } catch (error) {
          if (error?.code === "AUTHORIZATION_ERROR") return false;
          throw error;
        }
      };
      let result;
      if (csv) result = await exportPage({ docs, request, repository, session, visible, idField });
      else {
        const record = await repository.findById(id, { session });
        if (record[idField] !== id || !(await visible(record))) deny();
        const write = action === "uploadFile" || action === "deleteFile";
        // Check only the authorized parent inside the transaction. The
        // conditional update below also protects against a concurrent edit.
        if (action === "uploadFile" && request.file?.parentVersion !== undefined &&
            request.file.parentVersion !== record.version)
          throw new ConflictError("Record changed. Reload the record before uploading.");
        if (write && (!Number.isSafeInteger(record.version) || record.version < 1 ||
                      record.version === Number.MAX_SAFE_INTEGER))
          throw new ConflictError("Check the record version.");
        if (write && record.status === "published")
          throw new BusinessRuleError("Unpublish before changing attachments.");
        result = await transfer({ model, request, session, action, id, record, docs });
        if (write) {
          // This is the private repository under the journal decorator. The
          // attachment operation below emits exactly one durable audit.
          await repository.updateById(
            id,
            {
              version: record.version + 1,
              lastModifiedAt: new Date(),
              lastModifiedBy: request.user,
            },
            { session, expectedVersion: record.version, previous: record },
          );
        }
      }
      await append(session, [id], result.event, result.reason, undefined, result.details);
      return result.response;
    });
  };
}

async function guardDeletion(source, ids, session) {
  const docs = source.schema.$kimepopDocuments;
  if (!docs.files) return;
  const store = storage(source.db, session);
  for (const id of ids)
    if ((await index(store, key(docs.module, id))).length)
      throw new BusinessRuleError("Remove attachments before deleting the record.");
}

async function guardPublication(source, model, filter, set, session, idField) {
  const docs = source.schema.$kimepopDocuments;
  if (!docs.lockPublished) return;
  const prior = await model.findOne(filter, { status: 1, version: 1 }).session(session).lean().exec();
  if (!prior || !Number.isSafeInteger(prior.version))
    throw new ConflictError("Record changed. Reload the record.");
  filter.version = prior.version;
  const context = principals.getStore(),
    op = context?.recordOperation;
  const action = op?.entity === docs.entity && op.idField === idField && op.action;
  const transition =
    (action === "publish" && prior.status === "draft" && set.status === "published") ||
    (action === "unpublish" && prior.status === "published" && set.status === "draft");
  if (transition && hasPermission(context.workflowPrincipal?.grants, docs.permissions[action])) return;
  if (prior.status === "published" || set.status === "published")
    throw new BusinessRuleError("Use the publication commands. Unpublish before making changes.");
}

module.exports = { bind, guardDeletion, guardPublication, uploadLimit };
