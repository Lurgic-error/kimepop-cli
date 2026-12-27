const { randomUUID } = require("crypto");
const { logger } = require("../logging/logger");

/**
 * Audit middleware for buildMakeHandlers (CLAUDE.md §16.3 — audit records are
 * for side effects and custom events after commit).
 *
 * Pass the result into a module's handler `middleware` array and every
 * lifecycle and custom event on that module produces an audit record:
 *
 *   buildMakeHandlers({ ..., middleware: [makeAuditHandler({ entityType: "Asset" })] })
 *
 * Audit failures are logged and swallowed: an unwritable audit record must
 * not fail a request that already committed (§12.4).
 */
function makeAuditHandler({
  entityType,
  auditRepository = null,
  idField = null,
  log = logger,
}) {
  if (!entityType) throw new Error("makeAuditHandler requires entityType");

  const repository =
    auditRepository ?? require("./auditRepository").auditRepository;

  return async function auditMiddleware({ eventName, payload, context }) {
    try {
      // Generated lifecycle writes already have a transactional record. Preserve
      // custom subscribers and injected audit sinks without duplicating that record.
      const journal = !auditRepository && require("./durable").hasJournal(entityType);
      if (journal && context?.journalledEvents?.includes(eventName)) return;
      const entity = payload?.entity ?? context?.getEntity?.(payload) ?? null;
      const key = idField || context?.idField;

      await repository.create({
        auditId: randomUUID(),
        actor: journal ? (payload?.actor?.userId ? { userId: payload.actor.userId } : null) : payload?.actor ?? null,
        action: eventName,
        entityType,
        entityId: entity && key ? entity[key] ?? null : null,
        previousValue: journal ? null : payload?.previous ?? null,
        newValue: journal ? null : entity,
        reason: journal ? null : payload?.reason ?? null,
        ipAddress: journal ? null : payload?.metadata?.ipAddress ?? null,
        userAgent: journal ? null : payload?.metadata?.userAgent ?? null,
        correlationId: journal ? require("./durable").correlationId() : payload?.correlationId ?? null,
        occurredAt: payload?.occurredAt ?? new Date(),
      });
    } catch (error) {
      log.error(
        {
          err: error?.message,
          eventName,
          entityType,
          eventId: payload?.eventId,
          correlationId: journal ? null : payload?.correlationId,
        },
        "Failed to write audit record"
      );
    }
  };
}

module.exports = { makeAuditHandler };
