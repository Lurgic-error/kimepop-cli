// A transaction decorator on generated business repositories. Keep event
// publication outside the transaction. A successful write here means both
// the business record and a metadata-only journal entry have committed.
const { randomUUID } = require("node:crypto");
const sql = require("../db/sql");
const { withTransaction, supportsTransactions } = require("../db/withTransaction");
const { principals } = require("../db/fieldPersistence");
const { normalizeEntityName } = require("../utils/inflection");
const { SystemError, isRetryableTransactionError } = require("../builders/errors/types");

const managed = new Set();
// A managed listener can correlate a committed write with its durable audit
// entry. Keep this private to the exact repository result. Never add a field
// to a business object, the public envelope, or a serialized response.
const journalIds = new WeakMap();

// Background and backfill operations do not have an HTTP request context.
// Leave their existing records alone. Do not read identifiers from the entity.
function correlationId() {
  const value = principals.getStore()?.correlationId;
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
    ? value : null;
}

async function atomic(db, session, work) {
  if (sql.ready())
    return sql.transaction(async (tx) => {
      if (session && session !== tx) throw new SystemError("Unbound audit transaction");
      return work(tx);
    });
  if (session) {
    if (!session.inTransaction?.() || session.client !== db.getClient())
      throw new SystemError("Audited writes require a transaction on the application connection.");
    try {
      return await work(session);
    } catch (error) {
      // An outer use case may catch an error. Never let it commit a partial write.
      if (session.inTransaction()) await session.abortTransaction();
      throw error;
    }
  }
  const driver = { connection: db, startSession: () => db.startSession() };
  if (!(await supportsTransactions(driver)))
    throw new SystemError(
      "Audited writes require a MongoDB replica set or mongos. Configure transactions first.",
    );
  return withTransaction(driver, work, { requireTransaction: true });
}

function audited(repository, { model, entityType, selectCopies }) {
  const { idField } = repository;
  const { eventPrefix } = normalizeEntityName(entityType);
  const result = { ...repository };
  const { auditLogModel, auditLogSchema } = require("./auditLog.model");
  // Repositories may run on a dedicated tenant connection. A transaction
  // session cannot be used with a model bound to another Mongo client.
  const auditModel = sql.modelFor(
    model.db === auditLogModel.db ? auditLogModel : model.db.model("auditLog", auditLogSchema),
  );
  managed.add(entityType);

  async function append(session, ids, action, reason, workflow, document) {
    if (!ids.length) return;
    const userId = principals.getStore()?.actor?.userId;
    const requestId = correlationId();
    const entries = ids.map((entityId) => {
      if (typeof entityId !== "string" || !entityId) throw new SystemError("Missing record identity.");
      return {
        auditId: randomUUID(),
        ...(requestId && { correlationId: requestId }),
        actor: userId ? { userId } : null,
        action: eventPrefix + "_" + action,
        ...(workflow && { workflowEvent: workflow.name, workflowReceipt: workflow.receipt }),
        ...(document && { newValue:document }),
        ...(reason && { reason }),
        entityType,
        entityId,
        occurredAt: new Date(),
      };
    });
    try {
      const saved = await auditModel.insertMany(entries, { session, ordered: true });
      if (saved.length !== entries.length) throw Error();
      return entries;
    } catch (error) {
      if (isRetryableTransactionError(error)) throw error;
      throw new SystemError("Could not append the transaction audit.");
    }
  }

  if (model.schema?.$kimepopDocuments)
    result.documentRequest = require("../db/documentFiles").bind({model,repository,append,atomic});

  function wrap(name, optionsIndex, action, multiple = false) {
    result[name] = (...args) => {
      const options = args[optionsIndex] || {};
      const context = principals.getStore();
      const keyed = model.schema?.$kimepopReplay && context?.keyed;
      if (keyed && (!context.replay || multiple)) require("../db/requestReplay").invalid();
      const work = async (session) => {
        const delivery = context?.delivery;
        const complete = keyed && await context.replay.claim(session, model, action, idField);
        if (delivery) await delivery.check(session, model, action);
        const call = args.slice(0, optionsIndex);
        call[optionsIndex] = { ...options, session };
        const written = await repository[name](...call);
        const rows = multiple ? written : [written];
        let recorded = action;
        let reference;
        let workflow;
        if (name === "updateById") {
          if (written.isArchived === true) recorded = "ARCHIVED";
          else if (
            options.previous &&
            Object.hasOwn(args[1] || {}, "status") &&
            written.status !== options.previous.status
          ) {
            recorded = "STATUS_CHANGED";
            const receipt = written.metadata?.workflow?.receipt;
            const named = model.schema?.$kimepopWorkflow?.eventLabel?.(options.previous.status, written.status);
            if (named || receipt?.auditEvent) {
              if (!named || !receipt?.decision || receipt.auditEvent !== named || !/^[a-f0-9]{64}$/.test(receipt.id))
                throw new SystemError("Workflow event audit unavailable.");
              workflow = { name: named, receipt: receipt.id };
            }
            if (model.schema?.$kimepopWorkflow && receipt?.decision) {
              reference = require("../utils/numbering").reasonFor(args[1].metadata);
              if (!reference || receipt.reference !== reference || receipt.revision !== written.version ||
                  receipt.from !== options.previous.status || receipt.status !== written.status)
                throw new SystemError("Workflow decision audit unavailable.");
            }
          } else if (model.schema?.$kimepopWorkflow && written.metadata?.workflow) {
            // Intermediate votes and explicit policy adoption are separate
            // audited decisions. They must not trigger an ordinary update link.
            const policy = written.metadata.workflow;
            if (policy.pending && options.reviewTask !== undefined) {
              const events = {
                request: "REVIEW_REQUESTED", assign: "REVIEW_ASSIGNED", reassign: "REVIEW_REASSIGNED",
                decline: "REVIEW_DECLINED", release: "REVIEW_RELEASED",
                delegate: "REVIEW_DELEGATION_REQUESTED", approveDelegation: "REVIEW_DELEGATED",
                reclaim: "REVIEW_RECLAIMED", revokeDelegation: "REVIEW_DELEGATION_REVOKED",
              };
              recorded = events[options.reviewTask.action];
              reference = require("../utils/numbering").reasonFor(args[1].metadata);
              if (!recorded || !reference) throw new SystemError("Review task audit unavailable.");
            }
            else if (policy.pending) recorded = "WORKFLOW_REVIEWED";
            else if (Object.hasOwn(policy, "migratedFrom")) recorded = "WORKFLOW_MIGRATED";
          }
        }
        // Trash retains the archive/restore delivery contract. The durable
        // journal distinguishes the reason for this lifecycle transition.
        let journal = recorded;
        if (model.schema?.$kimepopDocuments?.lockPublished && recorded==="STATUS_CHANGED") {
          if (written.status==="published" && options.previous?.status==="draft") journal="PUBLISHED";
          if (written.status==="draft" && options.previous?.status==="published") journal="UNPUBLISHED";
        }
        if (model.schema?.$kimepopTrash && !multiple) {
          if (name === "archiveById" && written.metadata?.kimepopTrash === written.version)
            journal = "TRASHED";
          if (name === "restoreById" && options.previous?.metadata?.kimepopTrash === options.previous?.version &&
              options.previous?.version != null)
            journal = "TRASH_RESTORED";
        }
        const entries = await append(
          session,
          rows.map((row) => row[idField]),
          journal,
          reference,
          workflow,
        );
        if (delivery) await delivery.stage(session, model, recorded, rows, entries, options.previous?.status);
        if (complete) await complete(written);
        if (!multiple && process.env.KIMEPOP_CONSOLE_AUDIT === "1")
          journalIds.set(written, entries[0].auditId);
        return written;
      };
      const pending = atomic(model.db, options.session, work);
      // Retry only a competing first insert in the private receipt bucket.
      // No business write has been attempted in that transaction.
      return !keyed || options.session ? pending : pending.catch(error => {
        if (error !== require("../db/requestReplay").collision) throw error;
        return atomic(model.db, null, work);
      });
    };
  }
  wrap("create", 1, "CREATED");
  wrap("createMany", 1, "CREATED", true);
  wrap("updateById", 2, "UPDATED");
  wrap("updateMany", 1, "UPDATED", true);
  wrap("archiveById", 2, "ARCHIVED");
  wrap("archiveMany", 2, "ARCHIVED", true);
  wrap("restoreById", 2, "RESTORED");
  wrap("restoreMany", 2, "RESTORED", true);

  result.deleteById = (id, options = {}) =>
    atomic(model.db, options.session, async (session) => {
      if (model.schema?.$kimepopReplay && principals.getStore()?.keyed) require("../db/requestReplay").invalid();
      const delivery = principals.getStore()?.delivery;
      const before = delivery?.needsPrevious && await repository.findById(id, { includeArchived: true, session });
      const removed = await repository.deleteById(id, { ...options, session });
      const entries = await append(session, [id], "DELETED");
      if (before) await delivery.stage(session, model, "DELETED", [before], entries);
      return removed;
    });
  result.deleteMany = (ids = [], options = {}) =>
    atomic(model.db, options.session, async (session) => {
      if (model.schema?.$kimepopReplay && principals.getStore()?.keyed) require("../db/requestReplay").invalid();
      const delivery = principals.getStore()?.delivery;
      const rows = await repository.findByIds(ids, {
        includeArchived: true,
        projection: delivery?.needsPrevious ? undefined : { [idField]: 1 },
        session,
      });
      const removed = await repository.deleteMany(ids, { ...options, session });
      if (removed.deletedCount !== rows.length) throw new SystemError("Deletion scope changed.");
      const entries = await append(
        session,
        rows.map((row) => row[idField]),
        "DELETED",
      );
      if (delivery?.needsPrevious) await delivery.stage(session, model, "DELETED", rows, entries);
      return removed;
    });
  result.syncCopies = (filter = {}, set = {}, options = {}) =>
    atomic(model.db, options.session, async (session) => {
      const rows = await selectCopies(filter, set, options, session);
      const synced = await repository.syncCopies(filter, set, { ...options, session });
      await append(
        session,
        rows.map((row) => row[idField]),
        "COPIES_SYNCED",
      );
      return synced;
    });
  return Object.freeze(result);
}
module.exports = {
  audited,
  correlationId,
  hasJournal: (entityType) => managed.has(entityType),
  journalId: (entity) => journalIds.get(entity),
};
module.exports.supportsReviewerClaims = true;
module.exports.supportsReviewerDelegation = true;
module.exports.supportsWorkflowDecisions = true;
module.exports.supportsWorkflowEvents = true;
module.exports.supportsTrash = true;
module.exports.supportsRequestReplay = true;
module.exports.supportsDocumentRoutes = true;
