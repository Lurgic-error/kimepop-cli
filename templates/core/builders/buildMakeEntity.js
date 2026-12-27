const { normalizeEntityName } = require("../utils/inflection");
const { ValidationError, BusinessRuleError } = require("./errors/types");

/**
 * Entity factory builder (CLAUDE.md §6).
 *
 * Produces immutable entities carrying the enterprise base fields, an
 * optional status lifecycle with guarded transitions (§6.4), and the
 * lifecycle methods in §6.5. Entities never touch the database, HTTP or
 * mongoose — everything they need arrives through this factory (§3.3).
 */
module.exports = function buildMakeEntity({
  ID,
  clock,
  entityName,
  validate,
  fieldRules = null,
  defaults = {},
  statuses = null,
  initialStatus = null,
  transitions = null,
}) {
  if (!entityName) throw new Error("buildMakeEntity requires entityName");
  if (!ID?.createID) throw new Error("buildMakeEntity requires ID.createID");
  if (!clock?.now) throw new Error("buildMakeEntity requires clock.now");

  const { idField, singular } = normalizeEntityName(entityName);

  const hasLifecycle = Array.isArray(statuses) && statuses.length > 0;
  const defaultStatus = hasLifecycle ? initialStatus ?? statuses[0] : null;

  function assertStatus(status) {
    if (!hasLifecycle || status == null) return;
    if (!statuses.includes(status)) {
      throw new ValidationError(
        `Invalid ${singular} status: ${status}`,
        [`allowed: ${statuses.join(", ")}`]
      );
    }
  }

  /** §6.4 — status changes go through the transition table, never freely. */
  function assertTransition(current, next) {
    if (!hasLifecycle || next == null || next === current) return;
    assertStatus(next);
    if (!transitions || Object.keys(transitions).length === 0) return;
    const allowed = transitions[current] || [];
    if (!allowed.includes(next)) {
      throw new BusinessRuleError(
        `Cannot change ${singular} status from ${current} to ${next}`,
        [`allowed from ${current}: ${allowed.join(", ") || "(none)"}`]
      );
    }
  }

  function requireActor(actor, action) {
    if (!actor) {
      throw new ValidationError(`Actor is required to ${action} a ${singular}.`);
    }
  }

  return function makeEntity(input = {}) {
    const {
      [idField]: id = ID.createID(),
      createdAt = clock.now(),
      lastModifiedAt = clock.now(),
      createdBy = null,
      lastModifiedBy = null,
      status = defaultStatus,
      isArchived = false,
      archivedAt = null,
      archivedBy = null,
      archiveReason = null,
      metadata = {},
      version = 1,
      // Persistence bookkeeping must not become entity state.
      _id,
      __v,
      id: _discardedId,
      ...rest
    } = input;

    const props = {
      [idField]: id,
      ...defaults,
      ...rest,
      ...(hasLifecycle ? { status } : {}),
      isArchived,
      archivedAt,
      archivedBy,
      archiveReason,
      metadata,
      version,
      createdAt,
      lastModifiedAt,
      createdBy,
      lastModifiedBy,
    };

    assertStatus(props.status);
    if (typeof fieldRules === "function") fieldRules(props);
    if (typeof validate === "function") validate(props);

    const toObject = () => ({ ...props });

    return Object.freeze({
      ...props,
      toObject,

      /** §6.5 — merge changes, bump version and modification stamps. */
      update(changes = {}, actor) {
        requireActor(actor, "update");
        if (props.isArchived) {
          throw new BusinessRuleError(
            `${singular} is archived and cannot be updated.`
          );
        }
        const {
          [idField]: _lockedId,
          createdAt: _lockedCreatedAt,
          createdBy: _lockedCreatedBy,
          version: _lockedVersion,
          ...safeChanges
        } = changes;

        if ("status" in safeChanges) {
          assertTransition(props.status, safeChanges.status);
        }

        return makeEntity({
          ...props,
          ...safeChanges,
          version: props.version + 1,
          lastModifiedAt: clock.now(),
          lastModifiedBy: actor,
        });
      },

      /** §6.5 — an explicit, audited status move. */
      changeStatus(next, actor, reason = null) {
        requireActor(actor, "change the status of");
        if (!hasLifecycle) {
          throw new BusinessRuleError(`${singular} has no status lifecycle.`);
        }
        // Archiving owns isArchived, archivedAt and archiveReason; a status
        // moved underneath it would leave them contradicting the status.
        if (props.isArchived) {
          throw new BusinessRuleError(`${singular} is archived; restore it first.`);
        }
        assertTransition(props.status, next);
        return makeEntity({
          ...props,
          status: next,
          metadata: require("../utils/numbering").statusMetadata(props.metadata, reason),
          version: props.version + 1,
          lastModifiedAt: clock.now(),
          lastModifiedBy: actor,
        });
      },

      archive(actor, reason) {
        requireActor(actor, "archive");
        if (!reason) {
          throw new ValidationError("Archive reason is required.");
        }
        if (props.isArchived) {
          throw new BusinessRuleError(`${singular} is already archived.`);
        }
        return makeEntity({
          ...props,
          ...(hasLifecycle && statuses.includes("archived")
            ? { status: "archived" }
            : {}),
          isArchived: true,
          archivedAt: clock.now(),
          archivedBy: actor,
          archiveReason: reason,
          version: props.version + 1,
          lastModifiedAt: clock.now(),
          lastModifiedBy: actor,
        });
      },

      restore(actor) {
        requireActor(actor, "restore");
        if (!props.isArchived) {
          throw new BusinessRuleError(`${singular} is not archived.`);
        }
        return makeEntity({
          ...props,
          ...(hasLifecycle ? { status: defaultStatus } : {}),
          isArchived: false,
          archivedAt: null,
          archivedBy: null,
          archiveReason: null,
          version: props.version + 1,
          lastModifiedAt: clock.now(),
          lastModifiedBy: actor,
        });
      },
    });
  };
};
