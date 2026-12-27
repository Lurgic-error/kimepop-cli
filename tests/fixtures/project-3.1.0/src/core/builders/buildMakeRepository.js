const { NotFoundError, ConflictError } = require("./errors/types");

/**
 * Repository builder (CLAUDE.md §8).
 *
 * Encapsulates every query for one model. Applies the archive filter by
 * default, normalises pagination/sort/projection, accepts an optional
 * session for transactional use cases (§8.7), and returns plain objects.
 * It performs no authorisation, publishes no events and writes no audit
 * records — those belong to policies, use cases and handlers respectively.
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
const forUpdate = (data, idField) =>
  stripImmutable(data, [...CREATE_ONLY_FIELDS, idField]);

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
  if (!doc || !projection || typeof projection !== "object") return doc;
  const excluded = Object.entries(projection)
    .filter(([, value]) => value === 0 || value === false)
    .map(([key]) => key);
  if (!excluded.length) return doc;
  const out = { ...doc };
  for (const key of excluded) delete out[key];
  return out;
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

  // model.modelName is camelCase per §7.3; messages reaching an API client
  // should read as a proper noun.
  const entityName = (model.modelName || "Entity").replace(/^./, (ch) =>
    ch.toUpperCase()
  );

  function activeFilter(filter = {}, includeArchived = false) {
    if (includeArchived) return filter;
    return { ...filter, isArchived: { $ne: true } };
  }

  return Object.freeze({
    idField,
    create,
    createMany,
    updateById,
    updateMany,
    findById,
    findOne,
    findAll,
    archiveById,
    archiveMany,
    restoreById,
    restoreMany,
    deleteById,
    deleteMany,
    exists,
    count,
  });

  /* ---------- create ---------- */

  async function create(data, { session } = {}) {
    try {
      const [doc] = await model.create([forCreate(data)], { session });
      return applyProjection(doc.toObject(), defaultProjection);
    } catch (error) {
      return handleRepositoryError(error, `Failed to create ${entityName}`);
    }
  }

  async function createMany(items = [], { session } = {}) {
    try {
      const docs = await model.insertMany(
        items.map(forCreate),
        { session, ordered: true }
      );
      return docs.map((doc) => applyProjection(doc.toObject(), defaultProjection));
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
  async function updateById(id, changes = {}, { session, expectedVersion } = {}) {
    try {
      const filter = { [idField]: id, isArchived: { $ne: true } };
      if (expectedVersion != null) filter.version = expectedVersion;

      const doc = await model
        .findOneAndUpdate(
          filter,
          { $set: forUpdate(changes, idField) },
          { new: true, runValidators: true, session, projection: defaultProjection }
        )
        .lean()
        .exec();

      if (!doc) throw await notFoundOrConflict(id, expectedVersion);
      return doc;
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
      if (!doc) throw new NotFoundError(`${entityName} not found`);
      return doc;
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

      const [data, total] = await Promise.all([
        model
          .find(finalFilter, projection)
          .sort(normalizeSort(sort))
          .skip(paging.skip)
          .limit(paging.limit)
          .session(session ?? null)
          .lean()
          .exec(),
        model.countDocuments(finalFilter).session(session ?? null).exec(),
      ]);

      const pages = Math.max(1, Math.ceil(total / paging.limit));
      return {
        data,
        meta: {
          page: paging.page,
          limit: paging.limit,
          total,
          pages,
          hasNext: paging.page < pages,
          hasPrev: paging.page > 1,
        },
      };
    } catch (error) {
      return handleRepositoryError(error, `Failed to list ${entityName}`);
    }
  }

  /* ---------- archive / restore ---------- */

  async function archiveById(id, archiveInfo = {}, { session, expectedVersion } = {}) {
    return updateById(id, archiveInfo, { session, expectedVersion });
  }

  async function archiveMany(ids = [], archiveInfo = {}, options = {}) {
    const results = [];
    for (const id of ids) results.push(await archiveById(id, archiveInfo, options));
    return results;
  }

  async function restoreById(id, restoreInfo = {}, { session } = {}) {
    try {
      const doc = await model
        .findOneAndUpdate(
          { [idField]: id, isArchived: true },
          { $set: forUpdate(restoreInfo, idField) },
          { new: true, runValidators: true, session, projection: defaultProjection }
        )
        .lean()
        .exec();
      if (!doc) {
        throw new NotFoundError(`${entityName} not found, or is not archived`);
      }
      return doc;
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

  async function deleteById(id, { session } = {}) {
    try {
      const result = await model
        .deleteOne({ [idField]: id }, { session })
        .exec();
      if (result.deletedCount !== 1) {
        throw new NotFoundError(`${entityName} not found`);
      }
      return { deleted: true, deletedCount: result.deletedCount };
    } catch (error) {
      return handleRepositoryError(error, `Failed to delete ${entityName}`);
    }
  }

  async function deleteMany(ids = [], { session } = {}) {
    try {
      const result = await model
        .deleteMany({ [idField]: { $in: ids } }, { session })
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

  /* ---------- helpers ---------- */

  /**
   * A no-match on a versioned update is ambiguous: the row may be gone, or
   * another writer may have moved it on. Distinguish so the caller gets a
   * 404 or a 409 rather than a generic failure.
   */
  async function notFoundOrConflict(id, expectedVersion) {
    if (expectedVersion == null) {
      return new NotFoundError(`${entityName} not found`);
    }
    const stillThere = await model.exists({ [idField]: id }).exec();
    return stillThere
      ? new ConflictError(
          `${entityName} was modified by another request. Reload and retry.`,
          [`expected version ${expectedVersion}`]
        )
      : new NotFoundError(`${entityName} not found`);
  }
};

module.exports.normalizePagination = normalizePagination;
module.exports.DRIVER_FIELDS = DRIVER_FIELDS;
module.exports.CREATE_ONLY_FIELDS = CREATE_ONLY_FIELDS;
module.exports.normalizeSort = normalizeSort;
module.exports.sanitizeFilter = sanitizeFilter;
module.exports.stripImmutable = stripImmutable;
module.exports.applyProjection = applyProjection;
