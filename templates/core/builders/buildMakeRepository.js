const { NotFoundError, ConflictError, BusinessRuleError } = require("./errors/types");
const { isDeepStrictEqual } = require("node:util");
const { SEARCH_LIMIT, SEARCH_TIMEOUT_MS } = require("../utils/lookupLimits");
const { FIELD_NAME } = require("../utils/fieldNames");

/**
 * Repository builder (CLAUDE.md §8).
 *
 * Encapsulates every query for one model. Applies the archive filter by
 * default, normalises pagination/sort/projection, accepts an optional
 * session for transactional use cases (§8.7), and returns plain objects.
 * It performs no authorisation, publishes no events and writes no audit
 * records. Generated repositories are decorated with the transaction journal
 * at composition time.
 */

/**
 * Mongo/mongoose bookkeeping. Writing `_id` back is rejected by the server
 * and writing `__v` defeats optimistic concurrency, so both are stripped
 * from every write.
 */
const DRIVER_FIELDS = ["_id", "id", "__v"];

/**
 * Additionally immutable once a record exists. These are legitimate on
 * create — that is when they are set — but an update must never move them.
 */
const CREATE_ONLY_FIELDS = ["createdAt", "createdBy"];

function stripImmutable(data = {}, extra = []) {
  const out = { ...data };
  for (const key of [...DRIVER_FIELDS, ...extra]) delete out[key];
  return out;
}

const forCreate = (data) => stripImmutable(data);
function forUpdate(data, idField, previous, changedFields = []) {
  const writable = stripImmutable(data, [...CREATE_ONLY_FIELDS, idField]);
  // An entity is a complete snapshot. Only persist what this operation
  // changed, so a concurrent copy refresh is not overwritten by that snapshot.
  const set = previous
    ? Object.fromEntries(Object.entries(writable).filter(([key, value]) => changedFields.includes(key) || !isDeepStrictEqual(value, previous[key])))
    : writable;
  // A ref assignment updates only its own revision marker. Replacing the
  // whole map would discard markers refreshed concurrently for other refs.
  if (set._copyVersions) {
    for (const [field, value] of Object.entries(set._copyVersions)) set[`_copyVersions.${field}`] = value;
    delete set._copyVersions;
  }
  return set;
}

/** §8.5 — page/limit normalisation, capped at 100. */
function normalizePagination({ page = 1, limit = 25 } = {}) {
  const normalizedPage = Math.max(1, Number(page) || 1);
  const normalizedLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  return {
    page: normalizedPage,
    limit: normalizedLimit,
    skip: (normalizedPage - 1) * normalizedLimit,
  };
}

function pageResult(data, { page, limit }, total) {
  const pages = Math.max(1, Math.ceil(total / limit));
  return { data, meta: { page, limit, total, pages, hasNext: page < pages, hasPrev: page > 1 } };
}

// Evaluate a predicate against the same public fields as a detail read,
// then narrow the *same snapshot*. A second fetch by ID could disclose a
// newer revision that no longer satisfies the predicate. Never silently
// ignore a projection that cannot be applied to an in-memory record.
function listProjector(projection, inputProjection) {
  if (!projection || isDeepStrictEqual(projection, inputProjection)) return row => row;
  if (typeof projection === "string") projection = projection.trim().split(/\s+/).filter(Boolean);
  if (Array.isArray(projection)) {
    projection = Object.fromEntries(projection.map(name =>
      name.startsWith("-") ? [name.slice(1), 0] : [name, 1]));
  }
  const entries = Object.entries(projection);
  if (!entries.length) return row => row;
  const include = Boolean((entries.find(([name]) => name !== "_id") || entries[0])[1]);
  for (const [name, flag] of entries) {
    if (!/^[\w]+$/.test(name) || ![1, 0, true, false].includes(flag) ||
        (name !== "_id" && Boolean(flag) !== include)) {
      throw new TypeError("Use an inclusion or exclusion list of field names for scoped lists.");
    }
  }
  if (!include) return row => applyProjection(row, projection);
  const keys = entries.filter(([, flag]) => flag).map(([name]) => name);
  if (!Object.hasOwn(projection, "_id")) keys.push("_id");
  return row => Object.fromEntries(keys.filter(name => Object.hasOwn(row, name)).map(name => [name, row[name]]));
}

/** "-createdAt name" -> { createdAt: -1, name: 1 } */
function normalizeSort(sort = "-createdAt") {
  if (sort && typeof sort === "object") return sort;
  if (typeof sort !== "string") return { createdAt: -1 };
  const parsed = sort.split(/[\s,]+/).reduce((acc, token) => {
    if (!token) return acc;
    if (token.startsWith("-")) acc[token.slice(1)] = -1;
    else acc[token] = 1;
    return acc;
  }, {});
  return Object.keys(parsed).length ? parsed : { createdAt: -1 };
}

/**
 * Strips fields excluded by an exclusion-style projection (`{ field: 0 }`)
 * from an already-materialised plain object.
 *
 * `findOne`/`findAll` hand their projection straight to Mongo, so an
 * excluded field never leaves the database. `create`/`createMany` cannot do
 * that — `Model.create()` has no projection option, the document already
 * exists in memory once Mongoose returns it — so this is the one place a
 * projection is enforced by deleting keys rather than by the query itself.
 * An inclusion-style projection (`{ field: 1 }`) is not supported here; the
 * one real use of `defaultProjection` across this codebase is hiding a
 * sensitive field, which is always exclusion-style.
 */
function applyProjection(doc, projection) {
  if (!doc) return doc;
  const excluded = Object.entries(projection || {})
    .filter(([, value]) => value === 0 || value === false)
    .map(([key]) => key);
  if (!excluded.length && !Object.prototype.hasOwnProperty.call(doc, "_copyVersions")) return doc;
  const out = { ...doc };
  delete out._copyVersions;
  for (const key of excluded) delete out[key];
  return out;
}

/**
 * Fields a copy sync may never write. Copy fields are denormalised display
 * values; identity, lifecycle and concurrency state belong to the record's
 * own use cases, and `version` in particular must not move under a writer
 * that is holding it.
 */
const SYNC_FORBIDDEN_FIELDS = ["version", "isArchived", "status", "_copyVersions", ...CREATE_ONLY_FIELDS];

/** Escapes every RegExp metacharacter so user text matches literally. */
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** §8.4 — never let a caller inject query operators. */
function sanitizeFilter(filter = {}) {
  if (filter == null || typeof filter !== "object" || Array.isArray(filter)) {
    return {};
  }
  const out = {};
  for (const [key, value] of Object.entries(filter)) {
    if (typeof key !== "string" || key.startsWith("$")) continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const nested = {};
      for (const [k, v] of Object.entries(value)) {
        // Allow comparison operators, reject code execution ones.
        if (k === "$where" || k === "$function" || k === "$accumulator") continue;
        nested[k] = v;
      }
      out[key] = nested;
    } else {
      out[key] = value;
    }
  }
  return out;
}

module.exports = function buildMakeRepository({
  model,
  idField,
  handleRepositoryError,
  defaultProjection = null,
  listProjection = null,
}) {
  if (!model) throw new Error("buildMakeRepository requires a model");
  if (!idField) throw new Error("buildMakeRepository requires idField");
  if (!handleRepositoryError) {
    throw new Error("buildMakeRepository requires handleRepositoryError");
  }

  const source = model;
  const fields = require("../db/fieldPersistence");
  const sql = require("../db/sql");
  const binding = fields.bindFields(model);
  const bindWorkflow = source.schema?.$kimepopWorkflow;
  const documents = source.schema?.$kimepopDocuments;
  const workflowActor = () => fields.principals.getStore()?.workflowPrincipal;
  const managedNames = [...(model.schema?.$kimepop?.fields || []),
    ...(model.schema?.$kimepop?.conditions || [])].map(f => f.name);
  const publicRow = row => binding ? binding.publicRow(row) : row;
  async function prepare(row, id, creating, session) {
    if (hierarchy) await hierarchy.write(row, id, creating, session);
    return binding ? binding.prepare(row, id, creating, session) : row;
  }
  const register = binding?.register;
  async function guardConditions(filter, set, session) {
    // A filtered response can omit a stored conditional field. Validate
    // against the authoritative row and require that revision on the write.
    const prior = await model.findOne(filter).session(session ?? null).lean().exec();
    if (!prior || !Number.isSafeInteger(prior.version) || prior.version < 1)
      throw new ConflictError("Record changed. Reload before editing.");
    binding.checkConditions(prior, set);
    filter.version = prior.version;
  }
  async function createRow(data, session) {
    const row = forCreate(data);
    if (documents?.lockPublished && row.status==="published")
      throw new BusinessRuleError("Start with a draft and publish it separately.");
    await bindWorkflow?.({ key: data[idField], changes:data, set:row, principal:workflowActor(),
      session: source.schema.$kimepopJournal && session });
    return row;
  }
  async function guardWorkflow(filter, changes, set, session, statusCommand, reviewTask, claimVersion) {
    // Reload authoritative facts without projection. The matching version
    // is then required by the very same write that advances the workflow.
    const prior = await model.findOne(filter).session(session ?? null).lean().exec();
    if (!prior) throw new ConflictError("Record changed. Reload before deciding.");
    if (!Number.isSafeInteger(prior.version) || changes.version !== prior.version + 1)
      throw new ConflictError("Record changed. Reload before deciding.");
    filter.version = prior.version;
    const schedule = source.schema.$kimepopSchedule;
    if (schedule?.schedule?.expireFrom && (statusCommand || set.status && prior.status !== set.status))
      await require("../jobs/expiry").checkExpiry(schedule, source.schema.$kimepopJournal && session,
        fields.principals.getStore(), prior, set, statusCommand);
    let qualified = false;
    if (bindWorkflow.restoreStatus && prior.isArchived && set.isArchived === false)
      set.status = bindWorkflow.restoreStatus(prior);
    if (bindWorkflow.requiresClaim?.(prior.status, set.status)) {
      if (!source.schema.$kimepopJournal || !session)
        throw new ConflictError("Review assignments require a transaction journal.");
      qualified = await bindWorkflow.authorizeClaim(fields.principals.getStore(),
        structuredClone(applyProjection(publicRow(prior), defaultProjection)));
    }
    await bindWorkflow({ key: filter[idField], previous:prior, changes, set, principal:workflowActor(), statusCommand,
      reviewTask, claimVersion, qualified, session: source.schema.$kimepopJournal && session });
  }
  const atomic = (session, work) => register ? register.atomic(session, work)
    : binding && sql.ready() ? sql.transaction(work) : work(session);
  model = sql.modelFor(model);
  const scope = source.schema?.$kimepopRecordScope &&
    require("../db/recordScope").bindScope(source, model, idField, fields.principals);
  if (scope) model = scope.model;
  const hierarchy = source.schema?.$kimepopHierarchy &&
    require("../db/hierarchy").bindHierarchy(source, model, idField);

  // model.modelName is camelCase per §7.3; messages reaching an API client
  // should read as a proper noun.
  const entityName = (model.modelName || "Entity").replace(/^./, (ch) =>
    ch.toUpperCase()
  );

  // Carry the version the caller actually saw across authored use cases.
  // Only bind it to the route record, never to an incidental related write.
  function reviewedVersion(id, current, changedFields) {
    const context = fields.principals.getStore();
    const change = context?.mutation;
    const batch = context?.recordBatch;
    const reviewed = batch?.idField === idField && batch.reviewed;
    if (!reviewed && (!change || change.params?.[idField] !== id)) return current;
    if (reviewed && !source.schema?.$kimepopJournal)
      throw new BusinessRuleError("Reviewed selections require an audited repository.");
    const version = reviewed ? reviewed.version(id, changedFields, source.schema.$kimepop) : change.version;
    if (!Number.isSafeInteger(version) || version < 1 || (current != null && current !== version))
      throw new ConflictError("Record changed. Reload and review the current version.");
    return version;
  }

  function activeFilter(filter = {}, includeArchived = false) {
    if (includeArchived) return filter;
    return { ...filter, isArchived: { $ne: true } };
  }

  const repository = Object.freeze({
    idField,
    create,
    createMany,
    updateById,
    updateMany,
    findById,
    findOne,
    findAll,
    findVisible,
    archiveById,
    archiveMany,
    restoreById,
    restoreMany,
    deleteById,
    deleteMany,
    exists,
    count,
    findByIds: scope ? (...args) => fields.readReference(() => findByIds(...args)) : findByIds,
    countWhere,
    syncCopies,
    searchPrefix,
  });

  if (!source.schema?.$kimepopJournal) return repository;
  return require("../audit/durable").audited(repository, {
    model: source,
    entityType: entityName,
    selectCopies(filter, set, options, session) {
      const { finalFilter } = copyPlan(filter, set, options);
      return model.find(finalFilter, { [idField]: 1 }).session(session).lean().exec();
    },
  });

  /* ---------- create ---------- */

  async function create(data, { session } = {}) {
    try {
      return await atomic(session, async session => {
        const value = await prepare(await createRow(data, session), data[idField], true, session);
        const [doc] = await model.create([value], { session });
        return publicRow(applyProjection(doc.toObject(), defaultProjection));
      });
    } catch (error) {
      return handleRepositoryError(error, `Failed to create ${entityName}`);
    }
  }

  async function createMany(items = [], { session } = {}) {
    try {
      return await atomic(session, async session => {
        const batch = [];
        for (const data of items) batch.push(await prepare(await createRow(data, session), data[idField], true, session));
        const docs = await model.insertMany(batch, { session, ordered: true });
        return docs.map(doc => publicRow(applyProjection(doc.toObject(), defaultProjection)));
      });
    } catch (error) {
      return handleRepositoryError(error, `Failed to bulk create ${entityName}`);
    }
  }

  /* ---------- update ---------- */

  /**
   * Optimistic concurrency: entities own `version` and hand back an
   * incremented one. When `expectedVersion` is supplied the write only lands
   * if the stored document is still at that version, so a concurrent writer
   * loses rather than silently overwriting (§7.4).
   */
  async function updateById(id, changes = {}, { session, expectedVersion, previous, changedFields, reviewTask, claimVersion } = {}) {
    try {
      if (register && !session) return await atomic(null, tx =>
        updateById(id, changes, {session:tx, expectedVersion, previous, changedFields, reviewTask, claimVersion}));
      if (scope) await scope.preflight(id, session, defaultProjection, publicRow);
      const filter = { [idField]: id, isArchived: { $ne: true } };
      expectedVersion = reviewedVersion(id, expectedVersion, changedFields);
      // The optional console precondition can only narrow a reviewed PATCH.
      // Check without a presentation projection inside the write transaction.
      const mutation = fields.principals.getStore()?.mutation;
      if (mutation?.params?.[idField] === id && mutation.emptyFile) {
        const name = mutation.emptyFile;
        if (!source.schema?.$kimepop?.fields?.some(f => f.name===name &&
            ["file","document","image"].includes(f.type)) || !Object.hasOwn(changes,name))
          throw new ConflictError("Expected a managed file field.");
        const current = await model.findOne(filter, { [name]: 1 }).session(session ?? null).lean().exec();
        if (!current || current[name] != null) throw new ConflictError("This file field is not empty.");
      }
      if (expectedVersion != null) filter.version = expectedVersion;
      const set = await prepare(forUpdate(changes, idField, previous, changedFields), id, false, session);
      if (documents?.lockPublished)
        await require("../db/documentFiles").guardPublication(source,model,filter,set,session,idField);
      if (reviewTask !== undefined && !bindWorkflow?.requiresClaim)
        throw new ConflictError("A review task requires the current workflow runtime.");
      if (bindWorkflow) await guardWorkflow(filter, changes, set, session,
        !changedFields && !changes.isArchived && Object.hasOwn(changes, "status"), reviewTask, claimVersion);
      if (register && reviewTask === undefined) await register.update(model, filter, id, changes, set, session);
      if (binding?.checkConditions) await guardConditions(filter, set, session);
      if (set.isArchived) await fields.guardReferences(source, [id], session, true);
      const copyGuards = Object.entries(set)
        .filter(([key, value]) => key.startsWith("_copyVersions.") && value)
        .map(([key, { targetId, version }]) => ({ $or: [
          { [`${key}.targetId`]: { $ne: targetId } },
          { [`${key}.version`]: { $lte: version } },
        ] }));
      // An intentionally refreshed copy can itself have gone stale since
      // resolution. Retry rather than lower the same target's revision.
      if (copyGuards.length) filter.$and = copyGuards;

      const doc = await model
        .findOneAndUpdate(
          filter,
          { $set: set },
          { returnDocument: "after", runValidators: true, session, projection: defaultProjection }
        )
        .lean()
        .exec();

      if (!doc) throw await notFoundOrConflict(id, expectedVersion, copyGuards.length > 0);
      return publicRow(doc);
    } catch (error) {
      return handleRepositoryError(error, `Failed to update ${entityName}`);
    }
  }

  async function updateMany(items = [], options = {}) {
    const results = [];
    for (const item of items) {
      const { [idField]: id, ...changes } = item;
      results.push(await updateById(id, changes, options));
    }
    return results;
  }

  /* ---------- read ---------- */

  async function findById(id, opts = {}) {
    return findOne({ [idField]: id }, opts);
  }

  async function findOne(
    filter = {},
    { includeArchived = false, projection = defaultProjection, session } = {}
  ) {
    try {
      const doc = await model
        .findOne(activeFilter(sanitizeFilter(filter), includeArchived), projection)
        .session(session ?? null)
        .lean()
        .exec();
      // A missing or inaccessible ID has one response under row policy.
      if (!doc && scope) scope.denied();
      if (!doc) throw new NotFoundError(`${entityName} not found`);
      return publicRow(doc);
    } catch (error) {
      return handleRepositoryError(error, `Failed to find ${entityName}`);
    }
  }

  /** §17.3 list envelope — data plus complete pagination meta. */
  async function findAll({
    filter = {},
    page = 1,
    limit = 25,
    sort = "-createdAt",
    includeArchived = false,
    projection = listProjection,
    session,
  } = {}) {
    try {
      const finalFilter = activeFilter(sanitizeFilter(filter), includeArchived);
      const paging = normalizePagination({ page, limit });

      const findPage = () =>
        model
          .find(finalFilter, projection)
          .sort(normalizeSort(sort))
          .skip(paging.skip)
          .limit(paging.limit)
          .session(session ?? null)
          .lean()
          .exec();
      const countAll = () =>
        model.countDocuments(finalFilter).session(session ?? null).exec();

      // A session runs one operation at a time. Issued together inside a
      // transaction, the count can reach the server ahead of the query that
      // starts the transaction and be refused (NoSuchTransaction).
      let data;
      let total;
      if (session) {
        data = await findPage();
        total = await countAll();
      } else {
        [data, total] = await Promise.all([findPage(), countAll()]);
      }

      return pageResult(binding ? data.map(publicRow) : data, paging, total);
    } catch (error) {
      return handleRepositoryError(error, `Failed to list ${entityName}`);
    }
  }

  // Only the caller defines visibility. A distinct method prevents an old
  // repository from silently ignoring an extra option on an unscoped findAll.
  async function findVisible({ filter, page, limit, sort, includeArchived = false, session }, visible) {
    if (typeof visible !== "function") throw new TypeError("A visibility predicate is required.");
    const paging = normalizePagination({ page, limit });
    const project = listProjector(listProjection, defaultProjection);
    // The original database cursor converts offset and limit independently
    // to integers. Keep the existing metadata for legacy fractional inputs.
    const offset = Math.trunc(paging.skip);
    const take = Math.trunc(paging.limit);
    const data = [];
    let total = 0;
    try {
      const query = model.find(activeFilter(sanitizeFilter(filter), includeArchived), defaultProjection)
        .sort(normalizeSort(sort)).session(session ?? null).lean().maxTimeMS(SEARCH_TIMEOUT_MS);
      const cursor = query.cursor({ batchSize: 100 });
      try {
        // Count the entire visible set while retaining just the requested page.
        for await (const row of cursor) {
          const record = publicRow(row);
          if (await visible(record) !== true) continue;
          if (total >= offset && data.length < take) data.push(project(record));
          total++;
        }
      } finally {
        await cursor.close();
      }
      return pageResult(data, paging, total);
    } catch (error) {
      return handleRepositoryError(error, `Failed to list ${entityName}`);
    }
  }

  /* ---------- archive / restore ---------- */

  async function archiveById(id, archiveInfo = {}, { session, expectedVersion, previous } = {}) {
    if (source.schema?.$kimepopTrash)
      archiveInfo = require("../utils/removal").archive(id, archiveInfo, previous, session);
    return updateById(id, archiveInfo, { session, expectedVersion, previous });
  }

  async function archiveMany(ids = [], archiveInfo = {}, options = {}) {
    const results = [];
    for (const id of ids) results.push(await archiveById(id, archiveInfo, options));
    return results;
  }

  async function restoreById(id, restoreInfo = {}, { session, previous } = {}) {
    try {
      if (register && !session) return await atomic(null, tx =>
        restoreById(id, restoreInfo, {session:tx, previous}));
      if (scope) await scope.preflight(id, session, defaultProjection, publicRow);
      const filter = { [idField]: id, isArchived: true };
      if (source.schema?.$kimepopTrash)
        restoreInfo = require("../utils/removal").restore(restoreInfo, previous, session);
      const reviewed = reviewedVersion(id, previous?.version);
      if (reviewed != null) filter.version = reviewed;
      const set = await prepare(forUpdate(restoreInfo, idField, previous), id, false, session);
      if (bindWorkflow) await guardWorkflow(filter, restoreInfo, set, session, false);
      if (register) await register.update(model, filter, id, restoreInfo, set, session);
      if (binding?.checkConditions) await guardConditions(filter, set, session);
      const doc = await model
        .findOneAndUpdate(
          filter,
          { $set: set },
          { returnDocument: "after", runValidators: true, session, projection: defaultProjection }
        )
        .lean()
        .exec();
      if (!doc) {
        if (reviewed != null) throw await notFoundOrConflict(id, reviewed);
        throw new NotFoundError(`${entityName} not found, or is not archived`);
      }
      return publicRow(doc);
    } catch (error) {
      return handleRepositoryError(error, `Failed to restore ${entityName}`);
    }
  }

  async function restoreMany(ids = [], restoreInfo = {}, options = {}) {
    const results = [];
    for (const id of ids) results.push(await restoreById(id, restoreInfo, options));
    return results;
  }

  /* ---------- hard delete (§15.5 — restricted) ---------- */

  async function guardReviewDeletion(filter, session) {
    if (documents?.files || documents?.lockPublished) {
      const ids=typeof filter[idField]==="string" ? [filter[idField]] : filter[idField].$in;
      const rows=await model.find(filter,{[idField]:1,status:1}).session(session).lean().exec();
      if (rows.length !== ids.length) throw new NotFoundError("Record unavailable.");
      if (documents.lockPublished && rows.some(row=>row.status==="published"))
        throw new BusinessRuleError("Unpublish before deleting a record.");
      await require("../db/documentFiles").guardDeletion(source,ids,session);
    }
    if (!bindWorkflow) return;
    // Generated records omit pending until the first vote. Read the stored
    // marker in the same transaction as deletion, before touching children.
    const pending = "metadata.workflow.pending";
    const active = await model.exists({ ...filter, [pending]: { $exists: true } })
      .session(session ?? null).exec();
    if (active) throw new ConflictError("Complete or return the active review before deleting the record.");
    filter[pending] = { $exists: false };
  }

  async function deleteById(id, { session } = {}) {
    try {
      register?.denyDelete();
      if (scope) await scope.preflight(id, session, defaultProjection, publicRow);
      const reviewed = reviewedVersion(id);
      const filter = { [idField]: id };
      if (reviewed != null) filter.version = reviewed;
      await guardReviewDeletion(filter, session);
      if (hierarchy) await hierarchy.remove([id], session);
      await fields.guardReferences(source, [id], session);
      const result = await model
        .deleteOne(filter, { session })
        .exec();
      if (result.deletedCount !== 1) {
        if (reviewed != null) throw await notFoundOrConflict(id, reviewed);
        throw new NotFoundError(`${entityName} not found`);
      }
      return { deleted: true, deletedCount: result.deletedCount };
    } catch (error) {
      return handleRepositoryError(error, `Failed to delete ${entityName}`);
    }
  }

  async function deleteMany(ids = [], { session } = {}) {
    try {
      register?.denyDelete();
      const filter = { [idField]: { $in: ids } };
      await guardReviewDeletion(filter, session);
      if (hierarchy) await hierarchy.remove(ids, session);
      await fields.guardReferences(source, ids, session);
      const result = await model
        .deleteMany(filter, { session })
        .exec();
      return { deleted: true, deletedCount: result.deletedCount };
    } catch (error) {
      return handleRepositoryError(error, `Failed to bulk delete ${entityName}`);
    }
  }

  /* ---------- predicates ---------- */

  async function exists(filter = {}, { includeArchived = false } = {}) {
    try {
      const found = await model
        .exists(activeFilter(sanitizeFilter(filter), includeArchived))
        .exec();
      return Boolean(found);
    } catch (error) {
      return handleRepositoryError(error, `Failed to check ${entityName} existence`);
    }
  }

  async function count(filter = {}, { includeArchived = false } = {}) {
    try {
      return await model
        .countDocuments(activeFilter(sanitizeFilter(filter), includeArchived))
        .exec();
    } catch (error) {
      return handleRepositoryError(error, `Failed to count ${entityName}`);
    }
  }

  /* ---------- references (3.3.0 relations) ---------- */

  /**
   * One query for many ids — how a module resolves the records it refers to.
   * Ids are trimmed, deduplicated and anything that is not a non-empty string
   * is dropped; with nothing left no query is sent. Order is not guaranteed.
   */
  async function findByIds(
    ids = [],
    { includeArchived = false, projection = defaultProjection, session } = {}
  ) {
    const unique = [
      ...new Set(
        (Array.isArray(ids) ? ids : [])
          .filter((id) => typeof id === "string")
          .map((id) => id.trim())
          .filter(Boolean)
      ),
    ];
    if (!unique.length) return [];
    try {
      const rows = await model
        .find(activeFilter({ [idField]: { $in: unique } }, includeArchived), scope ? defaultProjection : projection)
        .session(session ?? null)
        .lean()
        .exec();
      if (scope) {
        // Check the detail shape and narrow that exact snapshot. A link is
        // a read and requires a positive authored decision on its target.
        const project = listProjector(projection, defaultProjection);
        const visible = [];
        for (const data of rows) {
          const row = publicRow(data);
          if (await scope.canLink(row)) visible.push(project(row));
        }
        return visible;
      }
      return binding ? rows.map(publicRow) : rows;
    } catch (error) {
      return handleRepositoryError(error, `Failed to find ${entityName} records`);
    }
  }

  /** `count` that joins a transaction — used to ask "is anything still referring to this?". */
  async function countWhere(filter = {}, { includeArchived = false, session, guardDependency = false } = {}) {
    try {
      if (scope && guardDependency) {
        await scope.guard(filter, includeArchived, session);
        return 0;
      }
      return await model
        .countDocuments(activeFilter(sanitizeFilter(filter), includeArchived))
        .session(session ?? null)
        .exec();
    } catch (error) {
      return handleRepositoryError(error, `Failed to count ${entityName}`);
    }
  }

  /**
   * Rewrites denormalised copy fields on every non-archived record matching
   * `filter`. It deliberately leaves `version` alone: a copy refresh is not
   * an edit, and bumping the version would 409 a user mid-edit for a change
   * they never made.
   */
  function copyPlan(filter, set, { source }) {
    if (hierarchy) hierarchy.guardCopies(set);
    if (register && Object.keys(set || {}).some(key => key.split(".")[0] === "metadata"))
      throw new Error("syncCopies may not write number states.");
    const forbidden = [...SYNC_FORBIDDEN_FIELDS, idField, ...DRIVER_FIELDS, ...managedNames].filter(
      (field) => set && Object.prototype.hasOwnProperty.call(set, field)
    );
    if (!set || typeof set !== "object" || Array.isArray(set) || !Object.keys(set).length) {
      throw new Error(`syncCopies on ${entityName} needs at least one copy field to set`);
    }
    if (forbidden.length) {
      throw new Error(
        `syncCopies on ${entityName} may not write ${forbidden.join(", ")}; copy fields are never identity or lifecycle fields`
      );
    }
    const finalFilter = activeFilter(sanitizeFilter(filter));
    const values = { ...set };
    if (source) {
      const { field, targetId, version } = source;
      if (typeof field !== "string" || !FIELD_NAME.test(field) || typeof targetId !== "string" || !targetId || !Number.isSafeInteger(version) || version < 1) {
        throw new Error("syncCopies requires a reference field, targetId and positive source version");
      }
      const marker = `_copyVersions.${field}`;
      finalFilter[field] = targetId;
      // This predicate and the label/revision writes are one atomic update.
      // A missing marker supports rows created before revision tracking.
      finalFilter.$or = [
        { [`${marker}.targetId`]: { $ne: targetId } },
        { [`${marker}.version`]: { $lt: version } },
      ];
      values[marker] = { targetId, version };
    }
    return { finalFilter, values };
  }

  async function syncCopies(filter = {}, set = {}, { session, source } = {}) {
    const { finalFilter, values } = copyPlan(filter, set, { source });
    try {
      const result = await model
        .updateMany(finalFilter, { $set: values }, { session })
        .exec();
      return { count: result?.modifiedCount ?? result?.nModified ?? 0 };
    } catch (error) {
      return handleRepositoryError(error, `Failed to sync copies on ${entityName}`);
    }
  }

  /**
   * Case-insensitive anchored prefix search on one field, for the lookup
   * endpoint. The query text is escaped so it can never act as a pattern.
   */
  async function searchPrefix(
    field,
    q,
    { limit = SEARCH_LIMIT, projection = defaultProjection, session, stream = false } = {}
  ) {
    if (typeof field !== "string" || !field || field.includes("$") || field.includes(".")) {
      throw new Error(`searchPrefix on ${entityName} needs a plain field name, got ${String(field)}`);
    }
    const cappedLimit = Math.max(1, Math.min(SEARCH_LIMIT, Number(limit) || SEARCH_LIMIT));
    try {
      const query = model
        .find(
          activeFilter({ [field]: { $regex: `^${escapeRegExp(q)}`, $options: "i" } }),
          projection
        )
        .session(session ?? null)
        .lean();
      if (stream) {
        // Keep the generated display-field index usable. One cursor handles
        // duplicate labels without a secondary sort or offset pagination.
        return prefixRecords(query.sort({ [field]: 1 }).maxTimeMS(SEARCH_TIMEOUT_MS));
      }
      const rows = await query.sort({ [field]: 1 }).limit(cappedLimit).exec();
      return binding ? rows.map(publicRow) : rows;
    } catch (error) {
      return handleRepositoryError(error, `Failed to search ${entityName}`);
    }
  }

  async function* prefixRecords(query) {
    const cursor = query.cursor({ batchSize: SEARCH_LIMIT });
    try {
      for await (const record of cursor) yield publicRow(record);
    } catch (error) {
      handleRepositoryError(error, `Failed to search ${entityName}`);
    } finally {
      // Runs on exhaustion, policy errors and early return after 20 visible rows.
      await cursor.close();
    }
  }

  /* ---------- helpers ---------- */

  /**
   * A no-match on a versioned update is ambiguous: the row may be gone, or
   * another writer may have moved it on. Distinguish so the caller gets a
   * 404 or a 409 rather than a generic failure.
   */
  async function notFoundOrConflict(id, expectedVersion, copyConflict = false) {
    if (expectedVersion == null && !copyConflict) {
      return new NotFoundError(`${entityName} not found`);
    }
    const stillThere = await model.exists({ [idField]: id }).exec();
    return stillThere
      ? new ConflictError(
          `${entityName} was modified by another request. Reload and retry.`,
          [expectedVersion == null ? "reference copies changed" : `expected version ${expectedVersion}`]
        )
      : new NotFoundError(`${entityName} not found`);
  }
};

module.exports.normalizePagination = normalizePagination;
module.exports.supportsRecordScope = true;
module.exports.supportsTrash = true;
module.exports.DRIVER_FIELDS = DRIVER_FIELDS;
module.exports.CREATE_ONLY_FIELDS = CREATE_ONLY_FIELDS;
module.exports.normalizeSort = normalizeSort;
module.exports.sanitizeFilter = sanitizeFilter;
module.exports.stripImmutable = stripImmutable;
module.exports.applyProjection = applyProjection;
module.exports.escapeRegExp = escapeRegExp;
module.exports.SYNC_FORBIDDEN_FIELDS = SYNC_FORBIDDEN_FIELDS;
module.exports.supportsHierarchy = true;
module.exports.supportsReviewerClaims = true;
module.exports.supportsRelatedStatus = true;
module.exports.supportsWorkflowDecisions = true;
module.exports.supportsExpiry = true;
module.exports.supportsFieldConditions = true;
module.exports.supportsDocumentRoutes = true;
